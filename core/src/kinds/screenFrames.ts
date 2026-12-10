/**
 * A screen's frames: the user's clip as numbered JPEGs and a manifest in public/screens/<name>/ (tools/screenframes.py),
 * shown frame-exact for film time t. The engines hold each capture until `prepare(t)` has the frame decoded and on the
 * texture (Remotion's delayRender, HyperFrames' hf-seek waitUntil), so a frame depends on the film's time alone and a
 * frame rendered alone equals the same frame in a run ([pure-time]). The clip is resampled to the film's rate when it
 * is extracted, so film frame k after the screen comes on shows file k.
 */
import * as THREE from "three/webgpu";
import { clipFrame } from "./screenPlan.ts";

export type RGB3 = [number, number, number];
/** manifest.json: the frame rate the frames were extracted at (the film's), their count and size, and each frame's
 * mean linear color (sRGB decoded, 0..1), for the screen's light on the scan. */
export type ScreenManifest = { fps: number; count: number; w: number; h: number; avg: RGB3[] };

/** The clip frame to load at film time t, for a screen that comes on at tOn: the first before it (ready for tOn), the
 * last after the clip (or wrapped, with loop). The 1e-6 keeps a time computed as frame / fps on its own frame; the
 * rule is clipFrame's (src/kinds/screenPlan.ts), which is dark before tOn. */
export const frameIndex = (t: number, tOn: number, fps: number, count: number, loop = false) =>
  clipFrame(t, tOn, fps, count, loop) ?? 0;

export const frameFile = (i: number) => `${String(i).padStart(5, "0")}.jpg`;

type Bitmap = { close(): void; width: number; height: number };
/** How the frames are read; the page's fetch and createImageBitmap unless a test supplies its own. */
export type ScreenIo = { json: (url: string) => Promise<unknown>; image: (url: string) => Promise<Bitmap> };

const get = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r;
};
export const pageIo: ScreenIo = {
  json: async url => (await get(url)).json(),
  // Decoded as stored: no color management, no premultiplication, and turned upright here (flipY false on the
  // texture), which every backend honors for an ImageBitmap.
  image: async url => {
    const file = await (await get(url)).blob();
    return createImageBitmap(file, { imageOrientation: "flipY", premultiplyAlpha: "none", colorSpaceConversion: "none" });
  },
};

export function checkManifest(m: unknown, where: string): ScreenManifest {
  const bad = (what: string): never => {
    throw new Error(`${where}: ${what} (extract the clip again with tools/screenframes.py)`);
  };
  const o = (m ?? {}) as Partial<ScreenManifest>;
  if (!(typeof o.fps === "number" && o.fps > 0)) bad(`fps ${o.fps} is not a frame rate`);
  if (!(Number.isInteger(o.count) && o.count! > 0)) bad(`count ${o.count} is not a number of frames`);
  if (!(Number.isInteger(o.w) && Number.isInteger(o.h) && o.w! > 0 && o.h! > 0)) bad(`size ${o.w}x${o.h} is not a frame size`);
  if (!Array.isArray(o.avg) || o.avg.length !== o.count || o.avg.some(c => !Array.isArray(c) || c.length !== 3)) {
    bad(`avg has ${Array.isArray(o.avg) ? o.avg.length : "no"} colors for ${o.count} frames`);
  }
  return o as ScreenManifest;
}

export type ScreenFrames = {
  manifest: ScreenManifest;
  /** The texture the frames go on (raw values, as the splats store theirs: no color space). */
  texture: THREE.Texture;
  index: (t: number) => number;
  /** Puts the frame for film time t on the texture; resolves once it is decoded and will upload with the next draw. */
  prepare: (t: number) => Promise<void>;
  /** The frame's mean linear color at film time t (for its light on the scan: PieceLight.colorAt). */
  avgAt: (t: number) => RGB3;
  dispose: () => void;
};

/**
 * The frames of one screen: `url(file)` is where a file of its folder is served (manifest.json, 00000.jpg, ...), tOn
 * the film time it comes on, and `loop` whether it wraps past its last frame (else it holds it).
 */
export async function loadScreenFrames(url: (file: string) => string, tOn: number, io: ScreenIo = pageIo,
    loop = false): Promise<ScreenFrames> {
  const where = url("manifest.json");
  let raw: unknown;
  try {
    raw = await io.json(where);
  } catch (err) {
    throw new Error(`${where}: ${String((err as Error)?.message ?? err)} (make the frames with tools/screenframes.py)`);
  }
  const manifest = checkManifest(raw, where);
  const texture = new THREE.Texture();
  texture.colorSpace = THREE.NoColorSpace;
  texture.flipY = false;
  const index = (t: number) => frameIndex(t, tOn, manifest.fps, manifest.count, loop);
  let shown = -1;
  let asked = 0; // the latest request wins, whatever order the loads finish in
  return {
    manifest, texture, index,
    prepare: async (t) => {
      const i = index(t);
      const ticket = ++asked;
      if (i === shown) return;
      const file = url(frameFile(i));
      let bitmap: Bitmap;
      try {
        bitmap = await io.image(file);
      } catch (err) {
        throw new Error(`screen frame ${file}: ${String((err as Error)?.message ?? err)}`);
      }
      if (ticket !== asked) {
        bitmap.close();
        return;
      }
      const old = texture.image as Bitmap | null;
      texture.image = bitmap;
      texture.needsUpdate = true;
      shown = i;
      old?.close();
    },
    avgAt: (t) => manifest.avg[index(t)],
    dispose: () => {
      (texture.image as Bitmap | null)?.close();
      texture.dispose();
    },
  };
}
