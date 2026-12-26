import type { ArrayData } from "@sparkjsdev/radix/core";
import type { ServerState } from "./api.ts";

type Project = Partial<typeof import("@project/plyStream.ts")>;
type CacheState = Pick<ServerState, "scanCacheKey" | "scanCache">;
type Encoded = ReturnType<NonNullable<Project["encodeScanCache"]>>;
const yieldToPage = () => new Promise<void>(resolve => setTimeout(resolve, 0));

/** Show a saved scan's base color before its view-dependent color. `?firstpicture=0` waits for both, as before. */
const FIRST_PICTURE = true;
export const wantsBaseFirst = (search: string, { openScanCache }: Project) =>
  FIRST_PICTURE && typeof openScanCache === "function" && new URLSearchParams(search).get("firstpicture") !== "0";

export function scanCacheUrl(name: string, { scanCacheKey, scanCache }: CacheState) {
  if (scanCacheKey && scanCache?.[name]?.formatKey === scanCacheKey) return "/scan-cache/" + encodeURIComponent(name);
}

async function upload(name: string, { manifest, parts }: Encoded, sliceBytes: number, signal: AbortSignal) {
  const base = "/api/scan-cache/" + encodeURIComponent(name) + "/";
  async function send(path: string, init: RequestInit) {
    signal.throwIfAborted();
    const response = await fetch(base + path, { ...init, signal });
    if (!response.ok) throw Error("cache upload refused");
    return response;
  }
  const post = (path: string, body: object) => send(path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const { stamp, formatKey, bytes } = manifest;
  const { id } = await (await post("begin", { stamp, formatKey, bytes })).json();
  if (typeof id !== "string" || !/^[\w-]+$/.test(id)) return;
  function* slices() {
    for (const part of parts) {
      for (let at = 0; at < part.bytes.length; at += sliceBytes) {
        yield { offset: part.offset + at, body: part.bytes.subarray(at, at + sliceBytes) };
      }
    }
  }
  const pending = slices();
  async function run() {
    for (const { offset, body } of pending) {
      await send(id + "?offset=" + offset, { method: "PUT", body });
      await yieldToPage();
    }
  }
  await Promise.all([run(), run(), run()]);
  await post(id + "/commit", {});
}

// One queue per mount. Keep references only until the first frame, then process one scan at
// a time so multiple places still share a single limit of three in-flight slices.
export function createScanCache(
  { loadScanCache, encodeScanCache }: Project, { scanCacheKey: formatKey, scanCache }: CacheState,
  search: string, sliceBytes = 32 * 1024 * 1024,
) {
  const params = new URLSearchParams(search);
  if (!formatKey || !loadScanCache || !encodeScanCache || params.get("cache") === "0") return;
  const stop = new AbortController();
  const pending = new Map<string, { stamp: string; data: ArrayData }>();
  function dispose() {
    stop.abort();
    pending.clear();
  }
  let started = false;
  return {
    formatKey,
    url: (name: string) => scanCacheUrl(name, { scanCacheKey: formatKey, scanCache }),
    result(name: string, hit: boolean) {
      if (params.get("timing") === "1") console.log(`[timing] open:cache ${name} ${hit ? "hit" : "miss"}`);
    },
    save(name: string, stamp: string, data: ArrayData) {
      if (!started && !stop.signal.aborted && stamp) pending.set(name, { stamp, data });
    },
    async firstFrame() {
      if (started || !pending.size) return;
      started = true;
      await yieldToPage();
      for (const [name, { stamp, data }] of pending) {
        pending.delete(name);
        try {
          await upload(name, encodeScanCache(data, { stamp, formatKey }), sliceBytes, stop.signal);
        } catch {
          dispose();
          return;
        }
      }
    },
    dispose,
  };
}
