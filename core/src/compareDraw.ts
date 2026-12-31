import { Color, NearestFilter, NoColorSpace, RenderTarget, UnsignedByteType } from "three/webgpu";
import { ivec2, screenCoordinate, textureLoad, uniform } from "three/tsl";
import { SplatCollection, type SplatView } from "@sparkjsdev/radix";
import { fullScreenPass } from "./camera-sim.tsl.ts";
import { firstRight, visible, type Cut, type VersionDef } from "./compare.ts";
import { createFx } from "./fxlib.ts";
import { createSkyQuad } from "./glow.tsl.ts";
import { drawInOrder, finishFrame, renderFrameTo, syncEffectsGlow, weatherIssue, type Engine, type Mode } from "./phone.ts";
import type { FrameInputs } from "./track.ts";

export type Comparison = {
  draw(inp: FrameInputs, mode: Mode, cut: Cut): Promise<void>;
  recut(cut: Cut): Promise<void>;
  replace(i: number, def: VersionDef): Promise<void>;
  readonly draws: number;
  dispose(): void;
};

type Picture = { inp: FrameInputs; mode: Mode };

// Add every new per-look engine field here. The weather targets and the air map are not
// per look: each draw sets its own fog on them, so two foggy versions share one set.
// splats.view lives one level deeper and is saved alongside this group.
const fields = ["layers", "effects", "effectsGlow", "glow", "glowKey", "skyDay", "bgSky", "clear", "skyQuad", "weatherProblem"] as const;
type State = Pick<Engine, typeof fields[number]>;
type Version = {
  id: string; state: State; view: SplatView; target: RenderTarget;
  reference?: RenderTarget; last?: Picture;
};

function release(v: Version) {
  v.view.dropOrders();
  v.view.collection = SplatCollection.EMPTY;
  v.view.dispose();
  const s = v.state;
  s.effects?.uninstall(s.layers);
  s.effects?.dispose();
  s.glow?.dispose();
  s.skyQuad?.dispose();
  v.target.dispose();
}

function verify(defs: VersionDef[]) {
  if (!defs.length || defs.length > 2) throw Error("Choose one or two versions.");
  if (new Set(defs.map(d => d.id)).size !== defs.length) throw Error("Choose two different versions.");
  if (defs.some(d => d.fx?.items.some(it => it.kind === "morph"))) throw Error("Choose a film and looks without a morph.");
}

function mount(e: Engine, def: VersionDef): Version {
  const layers = e.layers.map(layer => layer.flatMap(entry =>
    entry.kind === "effect" ? [] : [{ ...entry, visible: entry.kind === "added" || entry.visible, object: entry.captured ?? entry.object }]));
  const state: State = { layers, effects: undefined, effectsGlow: 0, glow: undefined, glowKey: undefined,
    skyDay: undefined, bgSky: undefined, clear: 0, skyQuad: undefined, weatherProblem: undefined };
  const view = e.splats.viewFor("compare-" + def.id, { collection: SplatCollection.EMPTY });
  const target = new RenderTarget(e.rtA.width, e.rtA.height, {
    type: UnsignedByteType, colorSpace: NoColorSpace, depthBuffer: false, generateMipmaps: false,
    minFilter: NearestFilter, magFilter: NearestFilter,
  });
  const version = { id: def.id, state, view, target };
  try {
    const bg = def.background;
    if (bg && "sky" in bg) {
      state.bgSky = { top: new Color(...bg.sky.top), low: new Color(...bg.sky.low) };
    } else if (bg) {
      const [r, g, b] = bg.color.map(c => Math.min(255, Math.max(0, Math.round(c * 255))));
      state.clear = (r << 16) | (g << 8) | b;
    }
    // Graphics are hidden in a comparison, and a figure made of the scan's splats (kind formation) is one.
    const items = def.fx?.items.filter(it => it.kind !== "formation");
    if (def.fx && items?.length) {
      const fx = structuredClone({ ...def.fx, items });
      const shelter = items.some(it => it.kind === "snow" && it.shelter);
      if (shelter && !e.air) throw Error("Snow shelter needs a fresh air map. Remount the scene.");
      state.effects = createFx(fx, fx.glowKey, e.fxModes, undefined, shelter ? e.air : undefined);
      state.effects.install(layers);
      if (state.effects.weather) state.weatherProblem = weatherIssue(e, fx);
    }
    if (state.bgSky || def.fx?.items.some(it => it.kind === "night" && it.sky)) {
      state.skyQuad = createSkyQuad(e.renderer);
    }
    return version;
  } catch (error) {
    release(version);
    throw error;
  }
}

async function paint(e: Engine, v: Version, picture: Picture) {
  const saved = Object.fromEntries(fields.filter(key => Object.hasOwn(e, key)).map(key => [key, e[key]]));
  const hadView = Object.hasOwn(e.splats, "view");
  const view = e.splats.view;
  const target = e.renderer.getRenderTarget();
  v.last = undefined;
  try {
    Object.assign(e, v.state);
    e.splats.view = v.view;
    if (v.reference !== e.rtRef) {
      e.glow = undefined;
      syncEffectsGlow(e);
      v.state.glow?.dispose();
      Object.assign(v.state, { glow: e.glow, glowKey: e.glowKey, effectsGlow: e.effectsGlow });
      v.reference = e.rtRef;
    }
    await renderFrameTo(e, picture.inp, picture.mode, v.target);
    v.last = picture;
  } finally {
    Object.assign(e, saved);
    for (const key of fields) if (!Object.hasOwn(saved, key)) Reflect.deleteProperty(e, key);
    if (hadView) e.splats.view = view;
    else delete e.splats.view;
    e.renderer.setRenderTarget(target);
  }
}

function cutPass(a: RenderTarget, b: RenderTarget) {
  const boundary = uniform(0);
  // screenCoordinate is top-left on both backends. TextureNode.setupUV
  // already maps integer render-target loads to height - 1 - y on WebGL2.
  const pixel = ivec2(screenCoordinate);
  const left = textureLoad(a.texture, pixel);
  const right = textureLoad(b.texture, pixel);
  const quad = fullScreenPass(screenCoordinate.x.lessThan(boundary).select(left, right));
  return { a, b, boundary, quad };
}

export function createComparison(e: Engine, defs: VersionDef[]): Comparison {
  verify(defs);
  if (e.film?.portals.some(p => p.morphOnly)) throw Error("Choose a film without a morph.");
  if (e.portals || e.film?.portals.length) throw Error("Choose a film without portals.");
  const mountedAir = e.air;
  const versions: Version[] = [];
  let pass: ReturnType<typeof cutPass> | undefined;
  let picture: Picture | undefined;
  let draws = 0;
  let disposed = false;
  function dropPass() {
    pass?.quad.material.dispose();
    pass = undefined;
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    dropPass();
    for (const version of versions.splice(0)) release(version);
    dropWeather();
  }
  function dropWeather() {
    if (e.effects?.weather || versions.some(v => v.state.effects?.weather)) return;
    e.weather?.dispose();
    e.weather = undefined;
    e.air = mountedAir;
  }
  try {
    for (const def of defs) versions.push(mount(e, def));
  } catch (error) {
    dispose();
    throw error;
  }

  const show = (cut: Cut, next?: Picture) => drawInOrder(e, async () => {
    if (disposed) throw Error("Reopen the comparison.");
    if (next) picture = next;
    if (!picture) throw Error("Draw a frame before moving the line.");
    const { width, height } = e.rtA;
    const sides = versions.length === 1 ? [0] : visible(cut, width);
    for (const i of sides) {
      const v = versions[i];
      if (v.last !== picture || v.reference !== e.rtRef || v.target.width !== width || v.target.height !== height) {
        v.target.setSize(width, height);
        draws++;
        await paint(e, v, picture);
      }
    }
    // Never bind an uninitialized hidden target, even when the cut is at an end.
    const a = versions[sides[0]].target, b = versions[sides[1] ?? sides[0]].target;
    if (!pass || pass.a !== a || pass.b !== b) {
      dropPass();
      pass = cutPass(a, b);
    }
    pass.boundary.value = firstRight(cut, width);
    e.renderer.setRenderTarget(null);
    pass.quad.render(e.renderer);
    await finishFrame(e);
  });
  return {
    draw: (inp, mode, cut) => show(cut, { inp, mode }),
    recut: cut => show(cut),
    get draws() { return draws; },
    replace: (i, def) => drawInOrder(e, async () => {
      if (disposed || !versions[i]) throw Error("Choose an available side.");
      const updated = defs.map((d, j) => j === i ? def : d);
      verify(updated);
      dropPass();
      // Radix keys views by id. Retire an old view before reusing its key.
      const old = versions[i];
      if (old.id === def.id) {
        const oldDef = defs[i];
        release(old);
        try { versions[i] = mount(e, def); }
        catch (error) { versions[i] = mount(e, oldDef); throw error; }
      } else {
        versions[i] = mount(e, def);
        release(old);
      }
      defs = updated;
      dropWeather();
    }),
    dispose,
  };
}
