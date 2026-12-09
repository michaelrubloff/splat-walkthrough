import { Quaternion, Vector3 } from "three/webgpu";
import { createEngine, disposeEngine, renderFrame } from "../../src/phone.ts";
import { libraryModes } from "../../../review/src/libraryModes.ts";
import { previewItem, selectStill, type Inputs } from "./session.ts";
import { clipSample, ease, MORPH_HOLD, PATTERN_RISE } from "./clip.ts";

async function upload(url: string, body: Blob | Uint8ClampedArray<ArrayBuffer>) {
  const response = await fetch(url, { method: "POST", body });
  if (!response.ok) throw Error(await response.text());
}

export async function render(input: Inputs, endpoint: string) {
  const { frame, width, height, kind } = input;
  const center = new Vector3(0, 0, -frame.focus).applyQuaternion(new Quaternion().fromArray(frame.quat))
    .add(new Vector3().fromArray(frame.pos)).toArray();
  const item = previewItem(input, center);
  const clip = input.clip;
  const start = frame.t!;
  if (clip) {
    if (item.kind === "pattern") { item.t0 = start; item.ramp = clip.seconds * PATTERN_RISE; }
    else { item.t0 = start + MORPH_HOLD; item.dur = clip.seconds - 2 * MORPH_HOLD; }
  }
  const numbers = [...new Set(libraryModes[kind].map(m => m.number))];
  const engine = await createEngine({
    host: document.body, width, height, scene: input.scene, cam: input.camera, background: input.background,
    film: input.film, plyUrl: input.captures["scene.ply"], fileUrl: name => input.captures[name],
    debug: input.backend === "webgl2" ? { backend: "webgl2" } : undefined,
    fx: { items: [item], glow: 0, glowKey: 1 }, fxModes: { [kind]: numbers, easePatternProgress: clip ? ease : undefined },
    onGpu(info) {
      if (info.software || info.backend !== input.backend) throw Error("Requested " + input.backend + ", received " + JSON.stringify(info));
    },
  });
  let gpuError: Error | undefined;
  engine.renderer.onDeviceLost = info => { gpuError = Error("GPU device lost: " + info.message); };
  engine.renderer.onError = info => { gpuError = Error("GPU error: " + JSON.stringify(info)); };
  engine.renderer.debug.onShaderError = (gl, program) => { gpuError = Error(gl.getProgramInfoLog(program) || "GLSL link failed"); };
  try {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: !!clip })!;
    for (const job of input.jobs) {
      selectStill(item, job, input.overrides);
      let poster: Blob | undefined;
      for (let i = 0; i < (clip?.frames ?? 1); i++) {
        if (clip) {
          const elapsed = i / clip.fps;
          frame.t = start + elapsed;
          if (item.kind === "morph") {
            const { side } = clipSample(kind, clip, elapsed);
            const fs = frame.film!;
            fs.t = frame.t;
            fs.place = side === "target" ? item.to : item.place;
            fs.morph = side === "blend" ? 0 : undefined;
          }
        }
        await renderFrame(engine, frame, "final");
        // Present and copy in one browser task before the compositor clears the drawing buffer.
        engine.passB.quad.render(engine.renderer);
        ctx.drawImage(engine.renderer.domElement, 0, 0);
        if (i === (clip?.poster ?? 0)) poster = await new Promise<Blob>((ok, fail) => canvas.toBlob(
          blob => blob ? ok(blob) : fail(Error("JPEG encoding failed")), "image/jpeg", 0.85));
        if (gpuError) throw gpuError;
        if (clip) await upload(endpoint + "/" + job.file + "/frames/" + i, ctx.getImageData(0, 0, width, height).data);
      }
      await upload(endpoint + "/" + job.file, poster!);
    }
  } finally {
    await disposeEngine(engine);
  }
}
