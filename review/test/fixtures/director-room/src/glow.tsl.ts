import {
  AdditiveBlending, Color, HalfFloatType, LinearFilter, Matrix4, RenderTarget, Vector2, Vector3,
  type Camera, type Texture, type WebGPURenderer,
} from "three/webgpu";
import { Fn, clamp, mix, normalize, screenUV, texture, uniform, vec2, vec3, vec4 } from "three/tsl";
import { fullScreenPass } from "./camera-sim.tsl.ts";
import { FX_NIGHT } from "./fxMath.ts";
import { PORTAL_GLOW } from "./portalMath.ts";

/** ground: how bright the ground is against the horizon, for a sky that stands in for a flat color. Omit it for any other. */
export type Sky = { top: Color; low: Color; ground?: number };

export function createSkyQuad(renderer: WebGPURenderer) {
  const top = uniform(new Vector3());
  const low = uniform(new Vector3());
  const rotation = uniform(new Matrix4());
  const projectionInverse = uniform(new Matrix4());
  const perspective = uniform(true);
  // FX_SKY_QUAD_FRAG blends by the world height of the ray through this pixel.
  const height = () => {
    const ndc = vec2(screenUV.x, screenUV.y.oneMinus()).mul(2).sub(1);
    const view = projectionInverse.mul(vec4(ndc, 0.5, 1));
    const ray = perspective.select(view.xyz.div(view.w), vec3(0, 0, -1));
    return normalize(rotation.mul(vec4(ray, 0)).xyz).y;
  };
  const quad = fullScreenPass(Fn(() => {
    const y = height();
    const sky = mix(low, top, clamp(y, 0, 1).pow(FX_NIGHT.skyZenithPow));
    return vec4(mix(sky, low.mul(FX_NIGHT.skyGroundScale), clamp(y.mul(-FX_NIGHT.skyGroundSlope), 0, 1)), 1);
  })());
  // Built on first use, so that an ordinary sky compiles and draws what it always has. With both colors equal and
  // ground 1, a + (b - a) * x is exactly that color in every pixel (FX_SKY_QUAD_FLAT_FRAG).
  const ground = uniform(1);
  let flat: typeof quad | undefined;
  const flatQuad = () => flat ??= fullScreenPass(Fn(() => {
    const y = height();
    const sky = low.add(top.sub(low).mul(clamp(y, 0, 1).pow(FX_NIGHT.skyZenithPow)));
    return vec4(sky.add(low.mul(ground).sub(sky).mul(clamp(y.mul(-FX_NIGHT.skyGroundSlope), 0, 1))), 1);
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
      if (sky.ground === undefined) quad.render(renderer);
      else {
        ground.value = sky.ground;
        flatQuad().render(renderer);
      }
    } finally {
      renderer.autoClear = previous;
    }
  };
  return Object.assign(draw, { dispose: () => { quad.material.dispose(); flat?.material.dispose(); } });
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
