/**
 * A film's effects at one moment, as a function that runs on the CPU ([save-splat]).
 *
 * The formula is the picture's own: createWorldModifier (src/fxlib.ts) builds the shader, three prints it and
 * glslCpu.mts runs the text. three and Radix load only when a kernel is asked for, so a film's effects can be listed
 * without them.
 */
import type { FxItem } from "../src/track.ts";
import type { PatternUniforms } from "../src/morphlab/uniforms.ts";
import { compileGlsl, type Kernel } from "./glslCpu.mts";

/** Floats per splat, in and out: center 3, scales 3, quaternion xyzw 4, rgb 3, opacity 1. */
export const SPLAT_FLOATS = 14;
export type KernelOptions = { time: number; lens: readonly number[]; matrix: readonly number[]; glowKey: number };

async function engine() {
  try {
    const [three, radix, text, camera, fxlib, uniforms] = await Promise.all([import("three/webgpu"), import("@sparkjsdev/radix"),
      import("./shaderText.mts"), import("../src/camera-sim.tsl.ts"), import("../src/fxlib.ts"), import("../src/morphlab/uniforms.ts")]);
    return { ...three, ...radix, ...text, ...camera, ...fxlib, ...uniforms };
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : "";
    if (code !== "ERR_MODULE_NOT_FOUND" && code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") throw error;
    throw new Error("Saving a splat needs this project's three and Radix packages. In a Remotion or HyperFrames project, "
      + "install its packages (tools/deps.py). A PlayCanvas project has neither: save from a Remotion or HyperFrames project.");
  }
}

/** The shader's text, before it is compiled. Snow's haze depends on the lens and is not baked in: its fog is zero here. */
export async function fxShader(items: readonly FxItem[], opts: KernelOptions) {
  const { Matrix4, Vector3, Vector4, TSL, GpuSplats, shaderHarness, fullScreenPass, createWorldModifier,
    createPatternUniforms, setPatternUniforms } = await engine();
  const { Fn, property, uniform, vec4 } = TSL;
  const list = items.map((it): FxItem => {
    if (it.kind === "morph" || (it.kind === "pattern" && it.layout)) throw new Error(`fxKernel: ${it.kind} cannot be worked out one splat at a time`);
    return it.kind === "snow" ? { ...it, fog: 0 } : it;
  });
  const values: Record<string, number | boolean | number[]> = { fxTime: opts.time, fxLens: [...opts.lens] };
  const patterns = new Map<FxItem, PatternUniforms>();
  for (const it of list) {
    if (it.kind !== "pattern") continue;
    const u = createPatternUniforms();
    setPatternUniforms(u, it, opts.time);
    for (const [key, node] of Object.entries(u)) {
      const name = `fxPattern${patterns.size}_${key}`;
      node.setName(name);
      const { value } = node;
      values[name] = value instanceof Vector3 ? value.toArray() : value;
    }
    patterns.set(it, u);
  }
  const input = (name: string, value: InstanceType<typeof Vector3 | typeof Vector4> | number, type?: string) => uniform(value, type).setName(name);
  const at = {
    center: input("inCenter", new Vector3()), scales: input("inScales", new Vector3()),
    quaternion: input("inQuaternion", new Vector4()), rgb: input("inRgb", new Vector3()), opacity: input("inOpacity", 0),
    index: input("inRow", 0, "uint"),
  };
  const modify = createWorldModifier(list, opts.glowKey, input("fxTime", opts.time), input("fxLens", new Vector3(...opts.lens)),
    new Matrix4().fromArray(opts.matrix), patterns);
  const { renderer, build } = shaderHarness("GLSL");
  const quad = fullScreenPass(Fn(() => {
    const s = modify(GpuSplats.Splat(at.center, at.scales, at.quaternion, at.rgb, at.opacity, at.index)).toVar();
    property("vec3", "outCenter").assign(s.get("center"));
    property("vec3", "outScales").assign(s.get("scales"));
    property("vec4", "outQuaternion").assign(s.get("quaternion"));
    property("vec3", "outRgb").assign(s.get("rgb"));
    property("float", "outOpacity").assign(s.get("opacity"));
    return vec4(0);
  })());
  let source = "";
  renderer.render = (mesh, camera) => { source = build(mesh, camera).fragmentShader; };
  quad.render(renderer);
  quad.material.dispose();
  return { source, values };
}

export async function fxKernel(items: readonly FxItem[], opts: KernelOptions): Promise<Kernel> {
  const { source, values } = await fxShader(items, opts);
  return kernelOf(source, values);
}

/** Compile a shader whose rows have the names fxShader gives them, and set what it reads of `values`. */
export function kernelOf(source: string, values: Record<string, number | boolean | readonly number[]>): Kernel {
  const kernel = compileGlsl(source, {
    inputs: ["inCenter", "inScales", "inQuaternion", "inRgb", "inOpacity"], row: "inRow",
    outputs: ["outCenter", "outScales", "outQuaternion", "outRgb", "outOpacity"],
  });
  for (const name of kernel.uniforms) if (Object.hasOwn(values, name)) kernel.set(name, values[name]);
  return kernel;
}
