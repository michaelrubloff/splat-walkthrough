import { ArrayData } from "@sparkjsdev/radix/core";
import type { FilmDoc } from "../film-types.ts";
import type { KeptTable } from "./keeper.ts";
import { freshMountOptions, releaseTables, type ScanTables } from "./remount.ts";
import type { View, ViewOptions } from "./view.ts";

type Request = { type: "scan-take" } | { type: "scan-keep"; tables: KeptTable[] };
type Reply = { type: "scan-tables"; tables: KeptTable[] } | { type: "scan-kept" };

function request(page: Window, message: Request, timeout: number): Promise<Reply> {
  const { parent, location: { origin } } = page;
  const expected = message.type === "scan-take" ? "scan-tables" : "scan-kept";
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      page.removeEventListener("message", receive);
    };
    const receive = (event: MessageEvent) => {
      if (event.source !== parent || event.origin !== origin || event.data?.type !== expected) return;
      cleanup();
      resolve(event.data);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("Keeper did not reply"));
    }, timeout);
    page.addEventListener("message", receive);
    try {
      parent.postMessage(message, origin, ArrayData.transferables(message));
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

// An empty result still confirms the keeper is there for the next reload.
export async function takeKeptTables(
  page: Window, fetchStamps: () => Promise<FilmDoc["scanStamps"]>, urlOf: (name: string) => string, timeout = 500,
): Promise<ViewOptions | undefined> {
  if (page.parent === page) return;
  const reply = await request(page, { type: "scan-take" }, timeout).catch(() => undefined);
  if (reply?.type !== "scan-tables" || !Array.isArray(reply.tables)) return;
  if (!reply.tables.length) return {};
  try {
    const tables: ScanTables = new Map();
    for (const { url, name, stamp, table } of reply.tables) {
      tables.set(url, { name, stamp, data: ArrayData.fromTransferable(table) });
    }
    return await freshMountOptions(tables, fetchStamps, urlOf);
  } catch {
    return {};
  }
}

export function dropKeptTables(page: Window) {
  if (page.parent === page) return;
  try { page.parent.postMessage({ type: "scan-drop" }, page.location.origin); } catch { /* best effort */ }
}

export function canKeepTables(
  view: Pick<View, "enginePath" | "backend" | "tables">, ready: boolean, fatalError: string | null,
) {
  return ready && fatalError === null && view.enginePath === "radix" && view.backend === "webgpu"
    && typeof view.tables === "function";
}

export async function keepAndReload(
  page: Window, view: Pick<View, "tables" | "dispose">, reload: () => void, timeout = 2000,
) {
  try {
    const scans = await releaseTables(view);
    if (!scans?.size) return;
    const tables = Array.from(scans, ([url, { name, stamp, data }]) => ({ url, name, stamp, table: data.toTransferable() }));
    scans.clear();
    await request(page, { type: "scan-keep", tables }, timeout);
  } catch {
    // An acknowledgement can be lost after ownership has already moved.
    dropKeptTables(page);
  } finally {
    reload();
  }
}
