import type { WebGPURenderer } from "three/webgpu";
import { ArrayFormats, GpuArrays, TextureLayout, type ArrayData } from "@sparkjsdev/radix";

// A scan opened from its base color (openScanCache): upload that, draw, then send the view-dependent color (SH) in
// slices between other work. Nothing here awaits. The caller decides when a slice may run.
export type StagePart = { data: ArrayData; arrays: GpuArrays; bundle: string; loaded: Promise<void> };
export type ScanStage = ReturnType<typeof createScanStage>;

/** GpuArrays.fromData with the bundle `rest` allocated and described, but not copied. */
export function uploadBase(renderer: WebGPURenderer, data: ArrayData, rest: string): GpuArrays {
  const names = Object.keys(data.bundles).filter(name => GpuArrays.supports(data.bundles[name].def));
  const arrays = new GpuArrays({
    renderer, capacity: data.capacity, bundles: Object.fromEntries(names.map(name => [name, data.bundles[name].def])),
  });
  arrays.upload(data, { bundles: names.filter(name => name !== rest) });
  arrays.upload(data, { bundles: [rest], count: 0 });
  return arrays;
}

const sliceBytes = 16 * 1024 * 1024;
const bytesPerSplat = ({ data, bundle }: StagePart) =>
  Object.values(data.bundles[bundle].def.channels).reduce((sum, format) => sum + ArrayFormats.info(format).bytes, 0);

/** `show` runs once, after the last slice of the last part, so every scan of a film switches together. */
export function createScanStage(parts: StagePart[], show: () => void, sliceRows?: number) {
  let ready = false;
  let done = false;
  let part = 0;
  let start = 0;
  const loaded = Promise.all(parts.map(p => p.loaded)).then(() => { ready = true; });
  loaded.catch(() => {}); // It can fail while the first picture is drawn, before anyone waits for it.
  return {
    /** Every part's SH is in page memory. */
    loaded,
    get done() { return done; },
    /** Upload one slice. True once the last is up and show() has run. */
    step() {
      if (done) return true;
      if (!ready) throw new Error("scanStage: the scan is still being read");
      const { data, arrays, bundle } = parts[part];
      // A slice starts on a whole texture row, so its padding matches a whole upload's.
      const row = TextureLayout.ROW_ELEMENTS;
      const rows = Math.max(1, Math.ceil((sliceRows ?? sliceBytes / bytesPerSplat(parts[part])) / row)) * row;
      const count = Math.min(rows, data.count - start);
      arrays.upload(data, { bundles: [bundle], srcStart: start, dstStart: start, count });
      start += count;
      if (start < data.count) return false;
      start = 0;
      if (++part < parts.length) return false;
      show();
      return done = true;
    },
    /** True while `data` still lacks SH, in page memory or on the GPU. */
    incomplete: (data: ArrayData) => !done && parts.some(p => p.data === data),
  };
}
