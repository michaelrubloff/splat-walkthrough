// Remotion adapter: draws the walkthrough from Remotion's frame clock.
// The picture is the shared phone camera (src/phone.ts) and each frame's inputs come from the shared sampler
// (src/track.ts frameInputs, on the walker model in src/motion.ts). This file only joins them to Remotion: the frame
// number, the delayRender holds, the scan's URL and the optional audio.
import { useLayoutEffect, useRef, useState } from "react";
import {
  AbsoluteFill,
  Html5Audio,
  cancelRender,
  continueRender,
  delayRender,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import * as MOTION from "./motion";
import * as BLOCKING from "./blocking";
import type { ResolvedLook } from "../scripts/lookFiles.mts";
import type { Background } from "./room";
import { FILM, FILM_AT } from "./portalState";
import { FX, FX_CLOCK } from "./fxState";
import { getEngine, renderFrame, type EngineDebug, type Mode } from "./phone";
import { frameHFov } from "./shape";
import { PHONE, frameInputs, type Exposure, type PhoneCam, type Track } from "./track";
import { GFX } from "./gfxItems";
import { needsFit } from "./gfxDesign";
import { buildGfx, type Gfx } from "./gfx";
import { filmCamFromMotion, resolveGfx } from "./gfxResolve";
import exposureData from "./generated/exposure.json";
import SCENE from "./scene.json" with { type: "json" };

// debug (diagnostic stills only): src/phone.ts EngineDebug (maxSh, clear, noDof, minAlpha, noGlow, noFx), plus:
// ply = alternative file in public/ (A/B tests of an edited capture).
// shots = test stills: output frame i renders walkthrough frame shots[i].f. Depth of field follows the lens schedule
// in motion.ts (pupilAt), unless shots[i].pupilMm overrides it (0 = off; a phone main camera is ≈ 3.9 mm).
// noGfx = the film without its graphics inside the scan (src/gfxItems.ts), to compare a still with and without.
// allowSoftwareGpu permits a software GPU for a diagnostic render ([rm-gpu]).
type Shot = { f: number; pupilMm?: number };
type Debug = EngineDebug & { ply?: string; shots?: Shot[]; noGfx?: boolean; allowSoftwareGpu?: boolean };
// A render-only Doorway project supplies the checked track from its own draft, never the raw preset.
export type WalkthroughProps = { doorway?: Track; look?: ResolvedLook; mode: Mode; withAudio: boolean; debug?: Debug; allowSoftwareGpu?: boolean };

// the phone (src/track.ts PHONE) with this film's lens (src/blocking.ts LENS_HFOV, converted for SHAPE via LENS_MODE)
const blocking = BLOCKING as typeof BLOCKING & { BACKGROUND?: Background | null };
const camFor = (width: number, height: number): PhoneCam => ({
  ...PHONE,
  hFov: frameHFov(blocking.LENS_HFOV, width, height, MOTION.LENS_MODE),
});
const expo = exposureData as unknown as Exposure;

// Prebuilt drafts may move the second capture and retime the clock. The entrance, phone
// and source files still belong to this project. Compare matrices across JS runtimes.
function matchesProject(track: Track, width: number, height: number) {
  const near = (a: number[], b: number[]) => a.length === b.length && a.every((x,i) => Math.abs(x-b[i]) < 1e-9);
  const f = track.film, p = f?.portals[0], original = FILM?.portals[0];
  const expected = camFor(width,height);
  return f?.aperture && p && original && FILM?.portals.length === 1 && FILM.places.length === 2 &&
    f.portals.length === 1 && f.places.length === 2 && p.from === 0 && p.to === 1 && !p.morphOnly &&
    p.radius === original.radius && near(p.matrix,original.matrix) && near(f.places[0].matrix,FILM.places[0].matrix) &&
    JSON.stringify(f.places.map(p => p.files)) === JSON.stringify(FILM.places.map(p => p.files)) &&
    Object.entries(expected).every(([k,v]) => Math.abs(track.camera[k as keyof PhoneCam]-v) < 1e-9) &&
    track.focusSource.startsWith("center autofocus (Doorway,") && !track.look && !track.repaint &&
    ["Fire","Energy","Seamless"].includes(f.aperture.material);
}

// The page's one engine (src/phone.ts), with the scan from public/. Survey.tsx shares it. FILM is undefined for a
// film of one capture. FILM also lists skies and added files in public/ for staticFile below.
// FX is the film's effects (src/fxState.ts), undefined when it has none.
export const engineFor = (
  width: number,
  height: number,
  host: HTMLDivElement,
  debug?: Debug,
  allowSoftwareGpu?: boolean,
  look?: ResolvedLook,
  doorway?: Track,
) =>
  getEngine({
    width,
    height,
    host,
    plyUrl: staticFile(debug?.ply ?? "scene.ply"),
    scene: SCENE,
    cam: doorway?.camera ?? camFor(width, height),
    debug,
    background: (look ? look.background : blocking.BACKGROUND) ?? undefined,
    film: doorway?.film ?? FILM,
    fx: look ? look.fx : FX,
    repaint: look?.repaint,
    fit: needsFit(GFX),
    hasGraphics: GFX.items.length > 0,
    fileUrl: staticFile,
    onGpu: ({ backend, adapter, software }) => {
      console.log(`[splat] gpu: ${backend}, software=${software}, adapter=${adapter}`);
      if (software && !(allowSoftwareGpu || debug?.allowSoftwareGpu)) {
        throw new Error(
          `[rm-gpu] software GPU (${backend}, ${adapter}). Set allowSoftwareGpu to true to use it.`,
        );
      }
    },
  });

// The graphics that stand inside the scan (src/gfxItems.ts; experimental), built once into the page's engine. With no
// items nothing is built, nothing is added to the scene and no frame changes.
let gfx: Promise<Gfx> | null = null;

export const Walkthrough: React.FC<WalkthroughProps> = ({ mode, withAudio, debug, allowSoftwareGpu, look, doorway }) => {
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();
  const hostRef = useRef<HTMLDivElement>(null);
  const [initHandle] = useState(() => delayRender("Loading the splat scene", { timeoutInMilliseconds: 600000 }));
  const initDone = useRef(false);

  // Layout effect, not useEffect: the delayRender hold must be registered synchronously
  // at commit, or Remotion can screenshot the previous frame (stale duplicate frames).
  useLayoutEffect(() => {
    // Loading scans and cover maps also holds this first frame. Give it the scene's startup budget.
    const handle = delayRender(`frame ${frame}`, { timeoutInMilliseconds: !initDone.current ? 600000 : 120000 });
    let canceled = false;
    (async () => {
      if (doorway && (look || debug || withAudio || allowSoftwareGpu || mode !== "final" || GFX.items.length || FX || blocking.BACKGROUND ||
          doorway.version !== 1 || doorway.format !== "splat-walkthrough-track" || doorway.fx || doorway.background ||
          doorway.fps !== fps || doorway.frameCount !== MOTION.DURATION_IN_FRAMES || doorway.frames.length !== doorway.frameCount ||
          doorway.size?.[0] !== width || doorway.size[1] !== height || doorway.frames[frame]?.frame !== frame ||
          !matchesProject(doorway, width, height))) {
        throw Error("Use a matching, silent Final Doorway draft in its own composition.");
      }
      const e = await engineFor(width, height, hostRef.current!, debug, allowSoftwareGpu, look, doorway);
      if ((doorway || e.film?.aperture) && (JSON.stringify(e.film) !== JSON.stringify(doorway?.film) ||
          JSON.stringify(e.cam) !== JSON.stringify(doorway?.camera)))
        throw Error("Reload the composition before switching doorway drafts.");
      if (!initDone.current) {
        initDone.current = true;
        continueRender(initHandle);
      }
      if (canceled) return;
      const shot = debug?.shots?.[frame];
      if (GFX.items.length || debug?.screenTest) {
        const g = await (gfx ??= buildGfx(e, resolveGfx(GFX, filmCamFromMotion(MOTION))));
        if (canceled) return;
        const t = (shot ? shot.f : frame) / fps; // the film's time alone ([pure-time])
        await g.prepare(t); // a screen's frame (src/kinds/screenFrames.ts), under this frame's delayRender
        if (canceled) return;
        g.setVisible(!debug?.noGfx);
        g.update(t);
      }
      const input = doorway ? doorway.frames[frame] :
        frameInputs(shot ? shot.f : frame, MOTION, e.cam, look?.exposure ?? expo, FILM_AT, look ? !!look.fx : FX_CLOCK);
      await renderFrame(e, input, mode, shot?.pupilMm);
      continueRender(handle);
    })().catch((err) => cancelRender(err));
    return () => {
      canceled = true;
      continueRender(handle);
    };
  }, [frame, width, height, fps, initHandle, mode, allowSoftwareGpu, look, doorway, debug, withAudio]);

  return (
    <AbsoluteFill style={{ backgroundColor: "black" }}>
      <div ref={hostRef} style={{ width: "100%", height: "100%" }} />
      {withAudio ? <Html5Audio src={staticFile("audio.wav")} /> : null}
    </AbsoluteFill>
  );
};
