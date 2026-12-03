/**
 * What this adapter changes in PlayCanvas's own splat shader, and nothing else:
 *
 *  1. Depth of field per splat, as the shared camera defines it (src/phone.ts, [dof], [focus-band]): each splat's
 *     footprint is widened by a Gaussian of sigma = focal_px * tan(aperture / 2) * max(0, |d - f| / d - focusBand)
 *     and its opacity lowered by sqrt(det(before) / det(after)), so the blur composites in sort order: no halos at
 *     depth edges and no see-through foreground. PlayCanvas has no per-splat depth of field of its own.
 *  2. The cap on a splat's on-screen radius. PlayCanvas fixes it at 1024 px whatever the render size; here it is a
 *     uniform, so it can grow with the output width like the other engines' ([pixel-radius], [pc-radius]).
 *
 * Both are edits to PlayCanvas's stock shader chunks, made when the page starts. Each edit names the exact stock
 * line it replaces and throws if that line is gone, so an engine update cannot silently drop them ([pc-pin]).
 */
import { buildFxShader } from "./fx-shader.ts";
import { shader, fragmentDecl, clipDisc } from "./portal-shader.ts";
import type { FxDef, PortalLook } from "../track.ts";
import * as pc from "playcanvas";

// xyzw = focus distance (m), tan(aperture / 2), focus band, the splat radius cap (px of the render target)
export const DOF_UNIFORM = "pcPhoneLens";
// diagnostic: 1 = clamp each splat's colour at white before it is blended, as an engine that stores 8-bit colours does
export const SPLAT_WHITE_UNIFORM = "pcSplatWhite";

const edit = (src: string, from: string, to: string, what: string) => {
  if (!src.includes(from)) {
    throw new Error(`PlayCanvas's splat shader changed (${what}): the line "${from.trim()}" is gone. This adapter is checked against the playcanvas version pinned in package.json ([pc-pin])`);
  }
  return src.replace(from, to);
};

// The covariance PlayCanvas works in is 4x pixels^2 (its "focal" is the full viewport times the projection scale,
// twice the focal length in pixels), so a blur of r px is (2r)^2 there.
const cornerGLSL = (stock: string) => {
  let s = stock;
  s = edit(
    s,
    "mat3 cov = transpose(T) * Vrk * T;",
    `mat3 cov = transpose(T) * Vrk * T;
	float pcDofVar = 0.0;
	if (${DOF_UNIFORM}.y > 0.0 && v.z < 0.0) {
		float pcBlur = max(0.0, abs((-v.z - ${DOF_UNIFORM}.x) / v.z) - ${DOF_UNIFORM}.z);
		float pcR = min(pcBlur * viewport_size.x * abs(center.projMat00) * ${DOF_UNIFORM}.y, 2.0 * ${DOF_UNIFORM}.w);
		pcDofVar = pcR * pcR;
	}`,
    "the 2D covariance",
  );
  // a splat too small to draw sharp may still be drawn once it is blurred
  s = edit(
    s,
    "gsplatFootprintSmallerThan(cov[0][0] + GSPLAT_CULL_LOWPASS, cov[0][1], cov[1][1] + GSPLAT_CULL_LOWPASS, minPixelSize)",
    "gsplatFootprintSmallerThan(cov[0][0] + GSPLAT_CULL_LOWPASS + pcDofVar, cov[0][1], cov[1][1] + GSPLAT_CULL_LOWPASS + pcDofVar, minPixelSize)",
    "the small-splat cull",
  );
  s = edit(
    s,
    "float diagonal1 = cov[0][0] + lowpass;",
    `pcDofAlpha = 1.0;
	if (pcDofVar > 0.0) {
		float pcA = cov[0][0] + lowpass;
		float pcD = cov[1][1] + lowpass;
		float pcB2 = cov[0][1] * cov[0][1];
		pcDofAlpha = sqrt(max((pcA * pcD - pcB2) / ((pcA + pcDofVar) * (pcD + pcDofVar) - pcB2), 0.0));
		lowpass += pcDofVar;
	}
	float diagonal1 = cov[0][0] + lowpass;`,
    "the low-pass filter",
  );
  s = edit(
    s,
    "float vmin = min(1024.0, min(viewport_size.x, viewport_size.y));",
    `float vmin = min(${DOF_UNIFORM}.w, min(viewport_size.x, viewport_size.y));`,
    "the 1024 px radius cap",
  );
  return `uniform vec4 ${DOF_UNIFORM};\n${s}`;
};

// modifySplatColor is PlayCanvas's own hook for changing a splat's colour; it runs after the corner is computed.
const modifyGLSL = (stock: string) =>
  edit(
    `float pcDofAlpha = 1.0;\nuniform float ${SPLAT_WHITE_UNIFORM};\n${stock}`,
    "void modifySplatColor(vec3 center, inout vec4 color) {",
    `void modifySplatColor(vec3 center, inout vec4 color) {\n\tcolor.a *= pcDofAlpha;\n\tif (${SPLAT_WHITE_UNIFORM} > 0.5) color.rgb = min(color.rgb, vec3(1.0));`,
    "the colour hook",
  );

// Keep splat colours as the scan stores them (gamma-encoded) when PlayCanvas's CameraFrame renders them into its
// linear HDR target, so they still blend in gamma space as they were trained ([pc-gamma]). Only CameraFrame needs
// this: a camera that renders splats straight into a target leaves the colours alone as long as tone mapping is off.
const outputGLSL = (stock: string) => {
  const head = edit(stock, "vec3 prepareOutputFromGamma(vec3 gammaColor, float depth) {", "vec3 pcStockOutput(vec3 gammaColor, float depth) {", "the output conversion");
  return `${head}\nvec3 prepareOutputFromGamma(vec3 gammaColor, float depth) { return gammaColor; }\n`;
};

export const patchSplatShader = (device: pc.GraphicsDevice, material: pc.ShaderMaterial, opts: { keepGamma: boolean; look?: PortalLook | null; fx?: FxDef | null }) => {
  if (device.isWebGPU) throw new Error("this adapter's splat shader edits are GLSL: it renders with WebGL2 ([pc-webgl2])");
  const stock = pc.ShaderChunks.get(device, pc.SHADERLANGUAGE_GLSL);
  const mine = material.getShaderChunks(pc.SHADERLANGUAGE_GLSL);
  const get = (name: string) => {
    const src = stock.get(name);
    if (!src) throw new Error(`PlayCanvas has no shader chunk "${name}" any more ([pc-pin])`);
    return src;
  };
  mine.set("gsplatCornerVS", cornerGLSL(get("gsplatCornerVS")));
  mine.set("gsplatModifyVS", modifyGLSL(get("gsplatModifyVS")));
  if (opts.keepGamma) mine.set("gsplatOutputVS", outputGLSL(get("gsplatOutputVS")));
  if (opts.look) {
    let vs = edit(get("gsplatVS"), "void main(void) {", shader(opts.look) + "\nvoid main(void) {", "portal declarations");
    vs = edit(vs, "vec3 modelCenter = getCenter();", `
      float component = float(loadPcId().r);
      bool ring = component == pRingId;
      pFar = (!ring && component != pNearId) ? 1.0 : 0.0;
      vec3 modelCenter = getCenter();
      portalScale = getScale();
      // The packed work buffer caches RGBA in getOpacity(). Read it before getColor().
      float opacityBeforePeel = getOpacity();
      vec4 portalColor = vec4(getColor(), opacityBeforePeel);
      if (ring) {
        int i = int(round(portalColor.r)) + 256 * int(round(portalColor.g));
        portalRingSplatWorld(i, pTime, pClock, pRM, pSide, pGain, pGround, pC, pX, pY, pN,
                             modelCenter, portalScale, portalColor);
      } else {
        float tear = pSide > 0.0 && pFar < 0.5 ? 1.0 : 0.0;
        portalPlaceSplat(int(splat.index), pTime, pClock, pRM, pGain, pLens, pC, pN, pX, pY,
                         tear, pLight, modelCenter, portalScale, portalColor);
      }
    `, "portal attributes");
    vs = edit(vs, "vec4 clr = vec4(getColor(), opacity);", "vec4 clr = portalColor;", "portal RGBA");
    vs = edit(vs, "vec4 clr = getColor();", "vec4 clr = portalColor;", "portal colour");
    vs = edit(vs, "gaussianUV = corner.uv;", `
      pScreen = gl_Position.xy / gl_Position.w;
      pDepth = -center.view.z;
      pViewC = (matrix_view * vec4(pC, 1.0)).xyz;
      pViewN = mat3(matrix_view) * pN * pSide;
      gaussianUV = corner.uv;
    `, "portal disc coordinates");
    mine.set("gsplatVS", vs);
    mine.set("gsplatPS", fragmentDecl + edit(get("gsplatPS"), "void main(void) {", "void main(void) {" + clipDisc, "portal depth cut"));
    mine.set("gsplatCornerVS", "vec3 portalScale;\n" + edit(cornerGLSL(get("gsplatCornerVS")),
      "vec3 scale = getScale();", "vec3 scale = portalScale;", "portal scale"));
  } else if (opts.fx) {
    const fxPatch = buildFxShader(opts.fx);
    let vs = edit(get("gsplatVS"), "void main(void) {", fxPatch.decls + "\nvoid main(void) {", "fx declarations");
    vs = edit(vs, "vec3 modelCenter = getCenter();", fxPatch.body, "fx attributes");
    vs = edit(vs, "vec4 clr = vec4(getColor(), opacity);", "vec4 clr = fxColor;", "fx RGBA");
    vs = edit(vs, "vec4 clr = getColor();", "vec4 clr = fxColor;", "fx colour");
    mine.set("gsplatVS", vs);
    let corner = edit(cornerGLSL(get("gsplatCornerVS")), "vec3 scale = getScale();", "vec3 scale = fxScale;", "fx scale");
    corner = edit(corner, "vec4 rotation = getRotation().yzwx;", "vec4 rotation = fxQuat;", "fx rotation");
    mine.set("gsplatCornerVS", "vec3 fxScale;\nvec4 fxQuat;\n" + corner);
  }
  material.update();
};
