// Location-scouting stills: one plain splat render per frame from src/generated/survey.json.
// No camera simulation — this is for finding subjects and planning the walk.
import { useLayoutEffect, useRef, useState } from "react";
import * as THREE from "three";
import { AbsoluteFill, cancelRender, continueRender, delayRender, useCurrentFrame, useVideoConfig } from "remotion";
import { FLOOR_Y, quatFromYPR } from "./motion";
import { FAR, toWorld } from "./places";
import { engineFor } from "./Walkthrough";
import { waitSorted } from "./phone";
import surveyViews from "./generated/survey.json";

// place: in a film of several places, the place this view is in; x, z, h and yaw are then in THAT place's own frame
// (tools/mkviews.py --place), as when it is surveyed alone
export type SurveyView = { x: number; z: number; h: number; yaw: number; pitch: number; hfov: number; place?: number };
export const SURVEY: SurveyView[] = surveyViews as SurveyView[];
const DEG = Math.PI / 180;

export type SurveyProps = { allowSoftwareGpu?: boolean; debug?: { allowSoftwareGpu?: boolean; sortTries?: number } };

export const Survey: React.FC<SurveyProps> = ({ allowSoftwareGpu, debug }) => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const hostRef = useRef<HTMLDivElement>(null);
  const [initHandle] = useState(() => delayRender("Loading scene", { timeoutInMilliseconds: 600000 }));
  const initDone = useRef(false);

  useLayoutEffect(() => {
    const handle = delayRender(`survey ${frame}`, { timeoutInMilliseconds: 120000 });
    (async () => {
      // scouting stills show the capture as it is: without the film's effects (some are at work from the first frame)
      const e = await engineFor(width, height, hostRef.current!, { ...debug, noFx: true }, allowSoftwareGpu);
      if (!initDone.current) {
        initDone.current = true;
        continueRender(initHandle);
      }
      const v = SURVEY[Math.min(frame, SURVEY.length - 1)];
      const tx = Math.tan((v.hfov / 2) * DEG);
      const cam = new THREE.PerspectiveCamera((2 * Math.atan((tx * height) / width)) / DEG, width / height, 0.05, FAR);
      const place = v.place ?? 0;
      if (place === 0) {
        cam.position.set(v.x, FLOOR_Y + v.h, v.z);
        cam.quaternion.copy(quatFromYPR(v.yaw * DEG, v.pitch * DEG, 0));
      } else {
        // the place's own frame -> the world it is unfolded into (src/places.ts)
        const p = toWorld(place, v.x, v.h, v.z);
        const q = toWorld(place, v.x + Math.cos(v.yaw * DEG), v.h, v.z + Math.sin(v.yaw * DEG));
        cam.position.copy(p);
        cam.quaternion.copy(quatFromYPR(Math.atan2(q.z - p.z, q.x - p.x), v.pitch * DEG, 0));
      }
      cam.updateMatrixWorld(true);
      const gaveUp = e.sortGaveUp;
      await waitSorted(e, cam, place);
      if (e.sortGaveUp > gaveUp) {
        throw new Error(`survey ${frame}: a splat sort did not settle (render with fewer tabs) ([rm-sort])`);
      }
      e.renderer.setRenderTarget(null);
      e.renderer.setClearColor(0x000000, 1);
      e.renderer.clear();
      e.renderer.render(e.scene, cam);
      e.renderer.getContext().finish();
      continueRender(handle);
    })().catch((err) => cancelRender(err));
    return () => continueRender(handle);
  }, [frame, width, height, initHandle, allowSoftwareGpu]);

  return (
    <AbsoluteFill style={{ backgroundColor: "black" }}>
      <div ref={hostRef} style={{ width: "100%", height: "100%" }} />
    </AbsoluteFill>
  );
};
