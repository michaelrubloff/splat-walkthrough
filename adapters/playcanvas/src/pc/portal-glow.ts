import { PORTAL_BLOOM_ADD_FRAG, PORTAL_BLOOM_BLUR_FRAG, PORTAL_GLOW, portalBloomBrightFrag, portalGlowStrength } from "../portalMath.ts";
import * as pc from "playcanvas";
import type { PortalLook } from "../track.ts";

export class UniformPass extends pc.RenderPassShaderQuad {
  values: Record<string, unknown> = {};
  execute() {
    for (const [key, value] of Object.entries(this.values)) this.device.scope.resolve(key).setValue(value);
    super.execute();
  }
}

export function buildGlow(device: pc.GraphicsDevice, quadVert: string, rtRef: pc.RenderTarget, look: PortalLook) {
  const refTex = rtRef.colorBuffer;
  const w = Math.max(PORTAL_GLOW.minTargetSize, Math.round(refTex.width / PORTAL_GLOW.downsample)),
    h = Math.max(PORTAL_GLOW.minTargetSize, Math.round(refTex.height / PORTAL_GLOW.downsample));
  const small = (name: string) =>
    new pc.RenderTarget({
      colorBuffer: new pc.Texture(device, { name, width: w, height: h, format: pc.PIXELFORMAT_RGBA16F, mipmaps: false,
        minFilter: pc.FILTER_LINEAR, magFilter: pc.FILTER_LINEAR, addressU: pc.ADDRESS_CLAMP_TO_EDGE, addressV: pc.ADDRESS_CLAMP_TO_EDGE }),
      depth: false,
    });
  const a = small("glow A"),
    b = small("glow B");
  const quad = (
    name: string,
    frag: string,
    target: pc.RenderTarget,
    values: Record<string, unknown>,
  ) => {
    const pass = new UniformPass(device);
    pass.shader = pc.ShaderUtils.createShader(device, {
      uniqueName: name,
      attributes: { vertex_position: pc.SEMANTIC_POSITION },
      vertexGLSL: quadVert,
      fragmentGLSL: frag,
    });
    pass.init(target);
    pass.values = values;
    return pass;
  };
  const bright = quad(
    "bright",
    portalBloomBrightFrag(look.glowKey),
    a,
    { tex: refTex, px: [1 / refTex.width, 1 / refTex.height] },
  );
  const glowPasses = [bright];
  for (const spread of PORTAL_GLOW.spreads) {
    const step = (spread * Math.min(refTex.width, refTex.height)) / PORTAL_GLOW.unitDivisor;
    glowPasses.push(
      quad("blur", PORTAL_BLOOM_BLUR_FRAG, b, { tex: a.colorBuffer, dir: [step / w, 0] }),
      quad("blur", PORTAL_BLOOM_BLUR_FRAG, a, { tex: b.colorBuffer, dir: [0, step / h] }),
    );
  }
  const add = quad(
    "addGlow",
    PORTAL_BLOOM_ADD_FRAG,
    rtRef,
    { glow: a.colorBuffer, k: 0 },
  );
  add.blendState = pc.BlendState.ADDBLEND;
  glowPasses.push(add);
  return {
    passes: glowPasses,
    update(planeDist: number) {
      add.values.k = portalGlowStrength(look.glow, planeDist);
    },
  };
}
