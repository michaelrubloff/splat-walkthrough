import * as THREE from "three/webgpu";
import {
  Break, Fn, If, Loop, bool, float, materialOpacity, max, mrt, perspectiveDepthToViewZ, positionView, screenUV,
  smoothstep, texture, vec2, vec4,
} from "three/tsl";
import { SplatRenderer } from "@sparkjsdev/radix";
import { fullScreenPass } from "./camera-sim.tsl.ts";
import type { Sky } from "./glow.tsl.ts";
import type { Engine } from "./phone.ts";

export const GFX_SOLID_LAYER = 2;
export const GFX_SEE_THROUGH_LAYER = 3;

export const cocPx = (depth: number, focus: number, apertureTan: number, focalPx: number, focusBand: number) =>
  depth > 0 && apertureTan > 0 ? Math.max(0, Math.abs(depth - focus) / depth - focusBand) * apertureTan * focalPx : 0;

type Scalar = THREE.Node<"float">;
export const cocNode = (depth: Scalar, focus: Scalar, apertureTan: Scalar, focalPx: number, band: Scalar | number) =>
  max(0, depth.sub(focus).abs().div(depth).sub(band)).mul(apertureTan).mul(focalPx);

/** The weighted depth texture stores meters times alpha in red and accumulated coverage in alpha. */
export type FitLayer = {
  depth: THREE.Texture;
  pieces: THREE.RenderTarget;
  reference: THREE.RenderTarget;
  prepare(e: Engine): void;
  composite(e: Engine, sky?: Sky): void;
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

export function createFitLayer({ rtRef, refCam, dof }: Pick<Engine, "rtRef" | "refCam" | "dof">): FitLayer {
  const { width, height } = rtRef;
  const depth = rtRef.textures[1];
  rtRef.texture.name = "output";
  depth.name = "splatDepth";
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
  const pieceDepth = texture(pieces.depthTexture!);
  const hardwareDepth = pieceDepth.sample(screenUV).r;
  const outputs = SplatRenderer.blendOutputs(mrt({ output: vec4(0), splatDepth: vec4(0) }));
  const transfer = fullScreenPass(vec4(0));
  transfer.material.blending = THREE.NoBlending;
  transfer.material.fragmentNode = outputs;
  const pieceColor = texture(pieces.texture);
  const texel = vec2(1 / width, 1 / height);
  const composite = fullScreenPass(Fn(() => {
    const near = float(refCam.near), far = float(refCam.far);
    const radius = (z: Scalar) => cocNode(z, dof.focus, dof.apertureTan, dof.focalPx, dof.band).min(dof.radiusCapPx);
    const meters = (d: Scalar) => perspectiveDepthToViewZ(d, near, far).negate();
    const splat = texture(rtRef.texture, screenUV);
    const under = pieceColor.sample(screenUV).level(float(0)).toVar();
    const sigma = float(0).toVar();
    If(dof.apertureTan.greaterThan(0).and(splat.a.lessThan(1)), () => {
      If(under.a.greaterThan(0), () => { sigma.assign(radius(meters(hardwareDepth))); }).Else(() => {
        // Just outside a silhouette, blur at the neighboring solid's depth. Empty pixels have no focus distance.
        const reach = max(radius(near), radius(far)).mul(3);
        const nearby = pieceColor.sample(screenUV).level(max(reach.mul(2), 1).log2()).a;
        If(nearby.greaterThan(0), () => {
          Loop(Math.ceil(Math.log2(3 * dof.radiusCapPx + 1)) + 1, ({ i }) => {
            const step = float(i).exp2();
            If(step.greaterThan(reach.ceil()), () => { Break(); });
            const found = bool(false).toVar();
            for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]]) {
              const uv = screenUV.add(texel.mul(vec2(x, y)).mul(step));
              const d = pieceDepth.sample(uv).r;
              If(d.lessThan(1), () => {
                sigma.assign(max(sigma, radius(meters(d))));
                found.assign(true);
              });
            }
            If(found, () => { Break(); });
          });
        });
      });
    });
    If(sigma.greaterThan(0), () => {
      // This five-tap binomial kernel has unit variance per axis. Mips integrate the gaps at large radii.
      const weights = [1, 4, 6, 4, 1];
      const lod = max(sigma.log2(), 0);
      under.assign(0);
      for (const [y, wy] of weights.entries()) for (const [x, wx] of weights.entries()) {
        const uv = screenUV.add(texel.mul(vec2(x - 2, y - 2)).mul(sigma));
        under.addAssign(pieceColor.sample(uv).level(lod).mul(wx * wy / 256));
      }
    });
    return splat.add(under.mul(splat.a.oneMinus()));
  })());
  composite.material.transparent = true;
  composite.material.blending = THREE.CustomBlending;
  composite.material.blendSrc = THREE.OneFactor;
  composite.material.blendDst = THREE.OneMinusSrcAlphaFactor;
  // Both destination depth buffers receive the exact tested surface, including holes in cutouts.
  for (const quad of [transfer, composite]) {
    quad.material.depthTest = quad.material.depthWrite = true;
    quad.material.depthFunc = THREE.AlwaysDepth;
    quad.material.depthNode = hardwareDepth;
  }
  return {
    pieces, depth, reference,
    prepare(e) {
      const r = e.renderer;
      r.setMRT(null);
      r.setRenderTarget(pieces);
      r.setClearColor(0, 0);
      r.clear();
      drawLayer(e, GFX_SOLID_LAYER);
      r.setRenderTarget(rtRef);
      r.setMRT(outputs);
      transfer.render(r);
    },
    composite(e, sky) {
      const r = e.renderer;
      const previous = r.autoClear;
      try {
        r.autoClear = false;
        r.setRenderTarget(reference);
        r.setClearColor(new THREE.Color().setHex(e.clear, THREE.LinearSRGBColorSpace), 1);
        r.clear();
        if (sky) e.skyQuad?.(e.refCam, sky);
        composite.render(r);
        drawLayer(e, GFX_SEE_THROUGH_LAYER);
      } finally {
        r.autoClear = previous;
      }
    },
    dispose() {
      for (const quad of [transfer, composite]) quad.material.dispose();
      reference.dispose();
      pieces.dispose();
    },
  };
}
