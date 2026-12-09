import {
  AdditiveBlending, Color, HalfFloatType, LinearFilter, Matrix4, RenderTarget, Vector2, Vector3,
  type Camera, type Texture, type WebGPURenderer,
} from "three/webgpu";
import { Fn, clamp, mix, normalize, screenUV, texture, uniform, vec2, vec3, vec4 } from "three/tsl";
import { fullScreenPass } from "./camera-sim.tsl.ts";
import { FX_NIGHT } from "./fxMath.ts";
import { PORTAL_GLOW } from "./portalMath.ts";

export type Sky = { top: Color; low: Color };

export function createSkyQuad(renderer: WebGPURenderer) {
  const top = uniform(new Vector3());
  const low = uniform(new Vector3());
  const rotation = uniform(new Matrix4());
  const projectionInverse = uniform(new Matrix4());
  const perspective = uniform(true);
  // FX_SKY_QUAD_FRAG blends by the world height of the ray through this pixel.
  const quad = fullScreenPass(Fn(() => {
    const ndc = vec2(screenUV.x, screenUV.y.oneMinus()).mul(2).sub(1);
    const view = projectionInverse.mul(vec4(ndc, 0.5, 1));
    const ray = perspective.select(view.xyz.div(view.w), vec3(0, 0, -1));
    const y = normalize(rotation.mul(vec4(ray, 0)).xyz).y;
    const sky = mix(low, top, clamp(y, 0, 1).pow(FX_NIGHT.skyZenithPow));
    return vec4(mix(sky, low.mul(FX_NIGHT.skyGroundScale), clamp(y.mul(-FX_NIGHT.skyGroundSlope), 0, 1)), 1);
  })());
  const draw = (camera: Camera, sky: Sky) => {
    top.value.set(sky.top.r, sky.top.g, sky.top.b);
    low.value.set(sky.low.r, sky.low.g, sky.low.b);
    projectionInverse.value.copy(camera.projectionMatrixInverse);
    rotation.value.extractRotation(camera.matrixWorld);
    perspective.value = camera.projectionMatrix.elements[15] === 0;
    const previous = renderer.autoClear;
    renderer.autoClear = false;
    try {
      quad.render(renderer);
    } finally {
      renderer.autoClear = previous;
    }
  };
  return Object.assign(draw, { dispose: () => quad.material.dispose() });
}

export function createBloom(renderer: WebGPURenderer, target: RenderTarget, key: number = PORTAL_GLOW.defaultKey) {
  const g = PORTAL_GLOW;
  const w = Math.max(g.minTargetSize, Math.round(target.width / g.downsample));
  const h = Math.max(g.minTargetSize, Math.round(target.height / g.downsample));
  const small = () => new RenderTarget(w, h, {
    type: HalfFloatType, depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter,
  });
  const a = small();
  const b = small();
  const px = vec2(1 / target.width, 1 / target.height);
  // portalBloomBrightFrag keys and caps each sample before downsampling.
  const bright = fullScreenPass(Fn(() => {
    const pick = (x: number, y: number) => clamp(texture(target.texture, screenUV.add(px.mul(vec2(x, y)))).rgb
      .sub(Number(key.toFixed(4))), 0, g.brightCap);
    return vec4(pick(-1, -1).add(pick(1, -1)).add(pick(-1, 1)).add(pick(1, 1)).mul(0.25), 1);
  })());

  // PORTAL_BLOOM_BLUR_FRAG takes two weighted pairs around a center tap.
  const blur = (source: Texture) => {
    const dir = uniform(new Vector2());
    const quad = fullScreenPass(Fn(() => {
      const pair = (distance: number) => {
        const offset = dir.mul(distance);
        return texture(source, screenUV.add(offset)).rgb.add(texture(source, screenUV.sub(offset)).rgb);
      };
      const c = texture(source, screenUV).rgb.mul(g.blurCenterWeight)
        .add(pair(g.blurTap1Offset).mul(g.blurTap1Weight)).add(pair(g.blurTap2Offset).mul(g.blurTap2Weight));
      return vec4(c, 1);
    })());
    return { dir, quad };
  };
  const horizontal = blur(a.texture);
  const vertical = blur(b.texture);
  const k = uniform(0.5);
  // PORTAL_BLOOM_ADD_FRAG adds the blurred highlights to the reference.
  const add = fullScreenPass(vec4(texture(a.texture, screenUV).rgb.mul(k), 1));
  add.material.transparent = true;
  add.material.blending = AdditiveBlending;
  const unit = Math.min(target.width, target.height) / g.unitDivisor;

  const draw = (strength: number) => {
    const previous = renderer.getRenderTarget();
    const autoClear = renderer.autoClear;
    try {
      renderer.autoClear = true;
      renderer.setRenderTarget(a);
      bright.render(renderer);
      for (const spread of g.spreads) {
        horizontal.dir.value.set(spread * unit / w, 0);
        renderer.setRenderTarget(b);
        horizontal.quad.render(renderer);
        vertical.dir.value.set(0, spread * unit / h);
        renderer.setRenderTarget(a);
        vertical.quad.render(renderer);
      }
      k.value = strength;
      renderer.autoClear = false;
      renderer.setRenderTarget(target);
      add.render(renderer);
    } finally {
      renderer.autoClear = autoClear;
      renderer.setRenderTarget(previous);
    }
  };
  return Object.assign(draw, { dispose() {
    a.dispose();
    b.dispose();
    for (const quad of [bright, horizontal.quad, vertical.quad, add]) quad.material.dispose();
  } });
}
