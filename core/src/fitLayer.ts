import * as THREE from "three/webgpu";
import {
  Break, Fn, If, Loop, Var, float, int, materialOpacity, max, mrt, perspectiveDepthToViewZ, positionView, screenUV,
  smoothstep, struct, texture, uniform, uniformTexture, vec2, vec3, vec4,
} from "three/tsl";
import { SplatRenderer } from "@sparkjsdev/radix";
import { fullScreenPass } from "./camera-sim.tsl.ts";
import type { Sky } from "./glow.tsl.ts";
import type { Engine } from "./phone.ts";
import { createFitShade, type PieceLightState } from "./fitShade.ts";

export const GFX_SOLID_LAYER = 2;
export const GFX_SEE_THROUGH_LAYER = 3;

export const cocPx = (depth: number, focus: number, apertureTan: number, focalPx: number, focusBand: number) =>
  depth > 0 && apertureTan > 0 ? Math.max(0, Math.abs(depth - focus) / depth - focusBand) * apertureTan * focalPx : 0;

/** One channel of the depth split and source-over composite, with straight input colors. */
export function fitPixelCpu(coverage: number, pieceDepth: number, piece: number, splatDepth: number,
  splat: number, alpha: number, background: number) {
  const over = (color: number, opacity: number, under: number) => color * opacity + under * (1 - opacity);
  return pieceDepth > 0 && splatDepth >= pieceDepth
    ? over(piece, coverage, over(splat, alpha, background))
    : over(splat, alpha, over(piece, coverage, background));
}

// A Radix projection is registered globally. Each splat draw binds its own engine's current blur target.
const depthBindings = new WeakMap<THREE.Object3D, ReturnType<typeof uniformTexture>>();
export const fitPieceDepth = Fn(builder => depthBindings.get(builder.object)!.sample(screenUV).r);

type Scalar = THREE.Node<"float">;
export const cocNode = (depth: Scalar, focus: Scalar, apertureTan: Scalar, focalPx: number, band: Scalar | number) =>
  max(0, depth.sub(focus).abs().div(depth).sub(band)).mul(apertureTan).mul(focalPx);

/** The weighted depth texture stores meters times alpha in red and accumulated coverage in alpha. */
export type FitLayer = {
  depth: THREE.Texture;
  pieces: THREE.RenderTarget;
  reference: THREE.RenderTarget;
  prepare(e: Engine): void;
  /** `lights`: the piece lights the frame's passes lit the scan with (their shade then spares that light). */
  composite(e: Engine, sky?: Sky, lights?: PieceLightState): void;
  dispose(): void;
};

export function setFitLayers(e: Engine, roots: THREE.Object3D[]) {
  if (!e.fit) return;
  const configured = new Set<THREE.NodeMaterial>();
  // Review can replace the optics and their attachments during a resize.
  const depth = texture(e.fit.depth, screenUV).onRenderUpdate(() => e.fit!.depth);
  const meters = depth.r.div(max(depth.a, 1e-6));
  const visibility = depth.a.mul(smoothstep(0, 0.05, positionView.z.negate().sub(meters))).oneMinus();
  for (const root of roots) root.traverse(obj => {
    const tagged = obj.layers.isEnabled(GFX_SEE_THROUGH_LAYER) || obj.parent?.layers.isEnabled(GFX_SEE_THROUGH_LAYER);
    if (!(obj instanceof THREE.Mesh)) {
      obj.layers.set(tagged ? GFX_SEE_THROUGH_LAYER : GFX_SOLID_LAYER);
      return;
    }
    const materials: THREE.NodeMaterial[] = Array.isArray(obj.material) ? obj.material : [obj.material];
    const seeThrough = tagged || materials.every(mat => mat.transparent);
    obj.layers.set(seeThrough ? GFX_SEE_THROUGH_LAYER : GFX_SOLID_LAYER);
    if (seeThrough) for (const mat of materials) {
      if (configured.has(mat)) continue;
      configured.add(mat);
      mat.transparent = true;
      mat.depthWrite = false;
      if (mat.fragmentNode) {
        const rgba = mat.fragmentNode as THREE.Node<"vec4">;
        mat.fragmentNode = vec4(rgba.rgb, rgba.a.mul(visibility));
      } else {
        mat.opacityNode = ((mat.opacityNode as Scalar | null) ?? materialOpacity).mul(visibility);
      }
    }
  });
}

function drawLayer(e: Engine, layer: number) {
  const mask = e.refCam.layers.mask;
  try {
    e.refCam.layers.set(layer);
    e.renderer.render(e.scene, e.refCam);
  } finally {
    e.refCam.layers.mask = mask;
  }
}

/** Highest useful coverage mip, from the depth interval of each visible solid. */
export function pieceSearchLod({ scene, refCam, rtRef, dof }: Engine): number {
  if (dof.apertureTan.value <= 0) return 0;
  const bounds = new THREE.Box3(), toView = new THREE.Matrix4();
  const frustum = new THREE.Frustum().setFromProjectionMatrix(refCam.projectionMatrix, refCam.coordinateSystem, refCam.reversedDepth);
  let radius = 0;
  scene.traverseVisible(obj => {
    if (!(obj instanceof THREE.Mesh) || !obj.layers.isEnabled(GFX_SOLID_LAYER)) return;
    const geo = obj.geometry;
    if (!geo.boundingBox) geo.computeBoundingBox();
    toView.multiplyMatrices(refCam.matrixWorldInverse, obj.matrixWorld);
    bounds.copy(geo.boundingBox!).applyMatrix4(toView);
    if (!frustum.intersectsBox(bounds)) return;
    // CoC is monotonic on each side of focus, so its maximum is at an endpoint.
    for (const z of [Math.max(refCam.near, -bounds.max.z), Math.min(refCam.far, -bounds.min.z)]) {
      radius = Math.max(radius, cocPx(z, dof.focus.value, dof.apertureTan.value, dof.focalPx, dof.band));
    }
  });
  if (radius === 0) return 0;
  // Sample a mip wide enough to see a source within three sigma on either side of the pixel.
  return Math.min(Math.floor(Math.log2(Math.max(rtRef.width, rtRef.height))),
    Math.max(1, Math.ceil(Math.log2(6 * Math.min(radius, dof.radiusCapPx)))));
}

export function createFitLayer({ rtRef, refCam, dof }: Pick<Engine, "rtRef" | "refCam" | "dof">): FitLayer {
  const { width, height } = rtRef;
  const depth = rtRef.textures[1];
  // Radix matches MRT textures by name and looks for "output". Nearest keeps textureLoad in composite branches.
  rtRef.texture.name = "output";
  depth.name = "splatDepth";
  rtRef.textures[2].name = "behind";
  for (const attachment of rtRef.textures) {
    attachment.generateMipmaps = false;
    attachment.minFilter = THREE.NearestFilter;
    attachment.magFilter = THREE.NearestFilter;
  }
  const options = { type: THREE.HalfFloatType, depthBuffer: true, generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter };
  const pieces = new THREE.RenderTarget(width, height, {
    ...options, depthTexture: new THREE.DepthTexture(width, height, THREE.UnsignedIntType),
  });
  const reference = new THREE.RenderTarget(width, height, options);
  const moments = new THREE.RenderTarget(width, height, { ...options, format: THREE.RGFormat, depthBuffer: false });
  moments.texture.name = "pieceMoments";
  const blurred = new THREE.RenderTarget(width, height, { type: THREE.HalfFloatType, count: 2, depthBuffer: false,
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  blurred.texture.name = "blurredPiece";
  blurred.textures[1].name = "pieceDepth";
  blurred.textures[1].format = THREE.RedFormat;
  const hardwareDepth = texture(pieces.depthTexture!, screenUV).r;
  const meters = perspectiveDepthToViewZ(hardwareDepth, float(refCam.near), float(refCam.far)).negate();
  const pieceColor = texture(pieces.texture);
  const sharp = pieceColor.sample(screenUV).level(float(0));
  // Filtering both moments with color gives thin rods and cutouts a depth even outside their sharp outline.
  const pack = fullScreenPass(vec4(meters.mul(sharp.a), sharp.a, 0, 0));
  const sourceDepth = texture(moments.texture);
  const texel = vec2(1 / width, 1 / height);
  const maxLod = uniform(0, "int");
  const blurredSample = struct({ color: "vec4", meters: "float" }, "BlurredPieceSample");
  const sample = Var(Fn(() => {
    const color = sharp.toVar();
    const mass = sourceDepth.sample(screenUV).level(float(0)).rg.toVar();
    const guide = mass.toVar();
    const firstOccupiedLod = int(0).toVar();
    // Usually the first coarse lookup rules out the whole neighborhood.
    If(guide.y.equal(0).and(maxLod.greaterThan(0)), () => {
      If(sourceDepth.sample(screenUV).level(float(maxLod)).g.greaterThan(0), () => {
        Loop({ start: 1, end: maxLod, condition: "<=" }, ({ i }) => {
          guide.assign(sourceDepth.sample(screenUV).level(float(i)).rg);
          If(guide.y.greaterThan(0), () => {
            firstOccupiedLod.assign(i);
            Break();
          });
        });
      });
    });
    If(guide.y.greaterThan(0).and(dof.apertureTan.greaterThan(0)), () => {
      const z = guide.x.div(guide.y);
      const sigma = cocNode(z, dof.focus, dof.apertureTan, dof.focalPx, dof.band).min(dof.radiusCapPx);
      // A near object can widen the scene bound. Only filter pixels within this source's own blur reach.
      const localLod = max(sigma.mul(6), 2).log2().ceil();
      If(sigma.greaterThan(0).and(float(firstOccupiedLod).lessThanEqual(localLod)), () => {
        color.assign(0);
        mass.assign(0);
        const lod = max(sigma.log2(), 0);
        // Pair adjacent taps of [1,4,6,4,1] with bilinear sampling on the selected mip.
        const taps = [[-1.2, 5], [0, 6], [1.2, 5]];
        for (const [y, wy] of taps) for (const [x, wx] of taps) {
          const uv = screenUV.add(texel.mul(vec2(x, y)).mul(sigma));
          color.addAssign(pieceColor.sample(uv).level(lod).mul(wx * wy / 256));
          mass.addAssign(sourceDepth.sample(uv).level(lod).rg.mul(wx * wy / 256));
        }
      });
    });
    return blurredSample(color, mass.y.greaterThan(0).select(mass.x.div(max(mass.y, 1e-8)), 0));
  })());
  const blur = fullScreenPass(vec4(0));
  blur.material.fragmentNode = mrt({ blurredPiece: sample.get("color"), pieceDepth: sample.get("meters") });
  const split = SplatRenderer.blendOutputs(mrt({ output: vec4(0), splatDepth: vec4(0), behind: vec4(0) }));
  for (const t of rtRef.textures) split.setClearColor(t.name, 0, 0);
  const shade = createFitShade(depth, moments.texture, dof.focalPx, width, height);
  const compositePass = (shaded: THREE.Node<"vec3">) => {
    const quad = fullScreenPass(Fn(() => {
      const front = texture(rtRef.texture, screenUV);
      const g = texture(blurred.texture, screenUV);
      const back = texture(rtRef.textures[2], screenUV);
      const factor = vec4(shaded, 1);
      return front.mul(factor).add(g.add(back.mul(factor).mul(g.a.oneMinus())).mul(front.a.oneMinus()));
    })());
    quad.material.transparent = true;
    quad.material.blending = THREE.CustomBlending;
    quad.material.blendSrc = THREE.OneFactor;
    quad.material.blendDst = THREE.OneMinusSrcAlphaFactor;
    // Only the last, see-through draw depth-tests against the sharp geometry.
    quad.material.depthTest = quad.material.depthWrite = true;
    quad.material.depthFunc = THREE.AlwaysDepth;
    quad.material.depthNode = hardwareDepth;
    return quad;
  };
  const composite = compositePass(vec3(shade.factor));
  // With piece lights: the same composite, its shade sparing their light; one per film's set of lights.
  let litComposite: { state: PieceLightState; quad: ReturnType<typeof compositePass> } | undefined;
  const compositeFor = (lights: PieceLightState | undefined) => {
    if (!lights?.slots.length) return composite;
    if (litComposite?.state !== lights) {
      litComposite?.quad.material.dispose();
      litComposite = { state: lights, quad: compositePass(shade.lit(lights)) };
    }
    return litComposite.quad;
  };
  return {
    pieces, depth, reference,
    prepare(e) {
      const r = e.renderer;
      r.setMRT(null);
      r.setRenderTarget(pieces);
      r.setClearColor(0, 0);
      r.clear();
      drawLayer(e, GFX_SOLID_LAYER);
      maxLod.value = pieceSearchLod(e);
      r.setRenderTarget(moments);
      pack.render(r);
      r.setRenderTarget(blurred);
      blur.render(r);
      const binding = depthBindings.get(e.splats);
      if (binding) binding.value = blurred.textures[1];
      else depthBindings.set(e.splats, uniformTexture(blurred.textures[1]));
      r.setRenderTarget(rtRef);
      r.setMRT(split);
    },
    composite(e, sky, lights) {
      const r = e.renderer;
      const previous = r.autoClear;
      try {
        r.autoClear = false;
        r.setRenderTarget(reference);
        r.setClearColor(new THREE.Color().setHex(e.clear, THREE.LinearSRGBColorSpace), 1);
        r.clear();
        if (sky) e.skyQuad?.(e.refCam, sky);
        shade.update(e);
        compositeFor(lights).render(r);
        drawLayer(e, GFX_SEE_THROUGH_LAYER);
      } finally {
        r.autoClear = previous;
      }
    },
    dispose() {
      for (const quad of [pack, blur, composite, ...(litComposite ? [litComposite.quad] : [])]) quad.material.dispose();
      litComposite = undefined;
      blurred.dispose();
      moments.dispose();
      reference.dispose();
      pieces.dispose();
    },
  };
}
