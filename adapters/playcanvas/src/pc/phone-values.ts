/**
 * The phone camera's derived numbers, with no renderer in them: the reference view, the two passes' uniform values,
 * the depth-of-field aperture and the splat size cap.
 *
 * These are the same formulas src/phone.ts (the three.js + Spark renderer the other engines share) has inline in
 * createEngine and renderFrame. PlayCanvas cannot run that file, so they are repeated here; each function names the
 * part of src/phone.ts it mirrors. Change one and you must change the other, or the engines stop sharing a camera.
 * (The skill's adapters/README.md lists moving them into one engine-neutral core file as the next step.)
 */
import { bloomLodFor, grainScaleFor, maxSplatRadius } from "../shape.ts";
import { tabWindow, type FrameInputs, type PhoneCam } from "../track.ts";

export { maxSplatRadius };
export type Mode = "final" | "meter";

// src/phone.ts, createEngine: "Reference render: oversized + supersampled so the sensor/EIS warp has margin."
export type ReferenceView = {
  outTan: [number, number]; // tan(half fov) of the output
  refTan: [number, number]; // tan(half fov) of the reference render
  width: number; // the reference render's size in pixels
  height: number;
  vFovDeg: number; // its vertical field of view
  aspect: number;
};
export const referenceView = (cam: PhoneCam, width: number, height: number): ReferenceView => {
  const tx = Math.tan((cam.hFov / 2) * (Math.PI / 180));
  const outTan: [number, number] = [tx, (tx * height) / width];
  const corner = 1 + cam.k1 + cam.ca;
  const refTan: [number, number] = [
    Math.tan(Math.atan(outTan[0] * corner) + (cam.overscanDeg * Math.PI) / 180),
    Math.tan(Math.atan(outTan[1] * (1 + cam.k1 * 0.4)) + (cam.overscanDeg * Math.PI) / 180),
  ];
  const ppu = (width / (2 * outTan[0])) * cam.supersample;
  return {
    outTan,
    refTan,
    width: Math.round(2 * refTan[0] * ppu),
    height: Math.round(2 * refTan[1] * ppu),
    vFovDeg: 2 * Math.atan(refTan[1]) * (180 / Math.PI),
    aspect: refTan[0] / refTan[1],
  };
};

// src/phone.ts, createEngine: maxPixelRadius is shared via src/shape.ts (maxSplatRadius: 512 * min(width, height) / 1080).

// src/phone.ts, apertureFor: a lens of entrance pupil D blurs a point at distance d into a disc of radius
// R = focal_px * D/(2f) * |d - f| / d; a Gaussian of sigma R/2 matches it, so tan(apertureAngle / 2) = D / (4f).
export const apertureFor = (pupilMm: number, focus: number) =>
  pupilMm > 0 ? 2 * Math.atan(pupilMm / 1000 / (4 * Math.max(0.2, focus))) : 0;

// src/phone.ts, createEngine (matA uniforms) and renderFrame step 2: the sensor pass
export const sensorValues = (cam: PhoneCam, view: ReferenceView, width: number, height: number, inp: FrameInputs) => {
  const [tabT0, tabT1] = tabWindow(cam);
  return {
    refTan: view.refTan,
    outTan: view.outTan,
    "qTab[0]": inp.qTab,
    tabT0,
    tabT1,
    readout: cam.readout,
    exposure: cam.exposure,
    rsCorr: cam.rsCorrection,
    k1: cam.k1,
    ca: cam.ca,
    bloom: cam.bloom,
    bloomLod: bloomLodFor(width, height),
    seed: (inp.frame % 997) + 0.37,
  };
};

// src/phone.ts, createEngine (matB uniforms) and renderFrame step 3: the image-processing pass
export const ispValues = (cam: PhoneCam, width: number, height: number, inp: FrameInputs, mode: Mode) => {
  const final = mode === "final";
  const wb = final ? inp.wb : [1, 1, 1];
  return {
    texel: [1 / width, 1 / height],
    gain: Math.pow(2, final ? inp.ev : 0),
    wb,
    sharpen: final ? cam.sharpen : 0,
    shading: cam.shading,
    // sensor grain is per pixel: keyed to the short side so 4K/6K and upright frames match 1080p at the same viewing size
    noiseAmt: final ? cam.noise * grainScaleFor(width, height) : 0,
    seed: (inp.frame % 1009) + 0.11,
    aspect: [1, height / width],
  };
};
