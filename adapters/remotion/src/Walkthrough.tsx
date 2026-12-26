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
import { PHONE, frameInputs, type Exposure, type PhoneCam } from "./track";
import { GFX } from "./gfxItems";
import { needsFit, withoutFormations } from "./gfxDesign";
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
export type WalkthroughProps = { look?: ResolvedLook; mode: Mode; withAudio: boolean; debug?: Debug; allowSoftwareGpu?: boolean };

// the phone (src/track.ts PHONE) with this film's lens (src/blocking.ts LENS_HFOV, converted for SHAPE via LENS_MODE)
const blocking = BLOCKING as typeof BLOCKING & { BACKGROUND?: Background | null };
const camFor = (width: number, height: number): PhoneCam => ({
  ...PHONE,
  hFov: frameHFov(blocking.LENS_HFOV, width, height, MOTION.LENS_MODE),
});
const expo = exposureData as unknown as Exposure;

// The page's one engine (src/phone.ts), with the scan from public/. Survey.tsx shares it. FILM is undefined for a
// film of one capture; otherwise it names the other places' files in public/ and the portals (src/portalState.ts).
// FX is the film's effects (src/fxState.ts), undefined when it has none.
export const engineFor = (
  width: number,
  height: number,
  host: HTMLDivElement,
  debug?: Debug,
  allowSoftwareGpu?: boolean,
  look?: ResolvedLook,
) =>
  getEngine({
    width,
    height,
    host,
    plyUrl: staticFile(debug?.ply ?? "scene.ply"),
    scene: SCENE,
    cam: camFor(width, height),
    debug,
    background: (look ? look.background : blocking.BACKGROUND) ?? undefined,
    film: FILM,
    fx: look ? look.fx : FX,
    fit: needsFit(GFX),
    hasGraphics: withoutFormations(GFX).items.length > 0,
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

export const Walkthrough: React.FC<WalkthroughProps> = ({ mode, withAudio, debug, allowSoftwareGpu, look }) => {
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();
  const hostRef = useRef<HTMLDivElement>(null);
  const [initHandle] = useState(() => delayRender("Loading the splat scene", { timeoutInMilliseconds: 600000 }));
  const initDone = useRef(false);

  // Layout effect, not useEffect: the delayRender hold must be registered synchronously
  // at commit, or Remotion can screenshot the previous frame (stale duplicate frames).
  useLayoutEffect(() => {
    const handle = delayRender(`frame ${frame}`, { timeoutInMilliseconds: 120000 });
    let canceled = false;
    (async () => {
      const e = await engineFor(width, height, hostRef.current!, debug, allowSoftwareGpu, look);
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
      await renderFrame(e, frameInputs(shot ? shot.f : frame, MOTION, e.cam, look?.exposure ?? expo, FILM_AT, look ? !!look.fx : FX_CLOCK), mode, shot?.pupilMm);
      continueRender(handle);
    })().catch((err) => cancelRender(err));
    return () => {
      canceled = true;
      continueRender(handle);
    };
  }, [frame, width, height, fps, initHandle, mode, allowSoftwareGpu, look]);

  return (
    <AbsoluteFill style={{ backgroundColor: "black" }}>
      <div ref={hostRef} style={{ width: "100%", height: "100%" }} />
      {withAudio ? <Html5Audio src={staticFile("audio.wav")} /> : null}
    </AbsoluteFill>
  );
};
