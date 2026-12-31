// The project's own portal check, run after an edit of a portal clock (spec 6.3). It reads only src/ and prints
// "  FAIL: ..." lines, so it runs alone (no timeline export first).
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { EditOp } from "./filmEdit-types.ts";
import { extractStderrLine } from "./watch.mts";

// Under the routes' 20 s answer budget, with room for the edit itself.
export const PORTAL_CHECK_TIMEOUT_MS = 15_000;
const MAX_OUT = 64 * 1024;

/**
 * `ok: false` is the script's own first `FAIL:` line: a portal that fails. `ran: false` is a check that could not run
 * (it crashed before printing a `FAIL:` line, could not start, or did not finish): it says nothing about the portals.
 */
export type PortalCheckResult = { ok: true } | { ok: false; line: string } | { ran: false; reason: string };

/** The notice for a check that could not run (shown as a note, never on the portal's blocks). */
export const couldNotRun = (reason: string): string => `The portal check could not run: ${reason}`;

/**
 * Runs `node scripts/portalcheck.mts` in the project folder, bounded at `timeoutMs`. Null when the project has no such
 * script (an older copy). The first failing line is the answer, without its `FAIL:` marker.
 */
export const runPortalCheck = (projectDir: string, timeoutMs = PORTAL_CHECK_TIMEOUT_MS): Promise<PortalCheckResult | null> => {
  const root = resolve(projectDir);
  if (!existsSync(resolve(root, "scripts", "portalcheck.mts"))) return Promise.resolve(null);
  return new Promise((res) => {
    const preload = new URL("./threeFallback.mts", import.meta.url).href;
    const child = spawn(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--import", preload, "scripts/portalcheck.mts"], {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    let settled = false;
    const finish = (value: PortalCheckResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      res(value);
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // already gone
      }
      finish({ ran: false, reason: `it did not finish in ${Math.round(timeoutMs / 100) / 10} s; run node scripts/portalcheck.mts in the project.` });
    }, timeoutMs);
    child.stdout?.on("data", (c: Buffer | string) => {
      out = (out + c.toString()).slice(-MAX_OUT);
    });
    child.stderr?.on("data", (c: Buffer | string) => {
      err = (err + c.toString()).slice(-MAX_OUT);
    });
    child.on("error", (e) => finish({ ran: false, reason: `it could not start (${e.message})` }));
    child.on("close", (code) => {
      // Only the script's own FAIL lines mark a portal; a crash (a missing package, say) is a notice instead.
      const fail = out.split(/\r?\n/).find((l) => /^\s*FAIL:/.test(l));
      if (fail) return finish({ ok: false, line: fail.replace(/^\s*FAIL:\s*/, "").trim() });
      if (code === 0) return finish({ ok: true });
      finish({ ran: false, reason: extractStderrLine(err, `it exited with code ${code}`) });
    });
  });
};

/** Does any of these edits change a portal clock? */
export const touchesPortals = (ops: EditOp[]): boolean => ops.some((o) => o.ref.list === "PORTAL_KEYS");

/** The failing line the window holds for the film as it is now, and the film JSON it is put into. */
export const createPortalCheckStore = () => {
  let held: string | null = null;
  let issued = 0;
  return {
    held: (): string | null => held,
    set: (line: string | null): void => {
      held = line;
    },
    /** Starts a check run; only the newest run may file its answer (see `finish`). */
    begin: (): number => ++issued,
    /** Files a run's answer unless a newer run has started since; says whether it was filed. */
    finish: (run: number, line: string | null): boolean => {
      if (run !== issued) return false;
      held = line;
      return true;
    },
    /** `json` with the held line on the blocks of the portal it names (every portal's when it names none). */
    overlay: (json: Buffer): Buffer => {
      if (held === null) return json;
      try {
        const film = JSON.parse(json.toString("utf8")) as { timeline?: { rows?: { id: string; kind: string; segments?: { ref?: { list: string; index?: number }; check?: string }[] }[] } };
        const named = /^portal (\d+)\b/.exec(held);
        const row = film.timeline?.rows?.find((r) => r.id === "portals" && r.kind === "segments");
        if (!row?.segments) return json;
        for (const seg of row.segments) {
          if (seg.ref?.list !== "PORTAL_KEYS") continue;
          if (named && seg.ref.index !== Number(named[1])) continue;
          seg.check = held;
        }
        return Buffer.from(JSON.stringify(film));
      } catch {
        return json;
      }
    },
  };
};

export type PortalCheckStore = ReturnType<typeof createPortalCheckStore>;
