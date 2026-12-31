import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";

/** What a client needs to find and confirm a running window. The file lives at review/out/window.json. */
export type WindowState = { port: number; pid: number; startedAt: string; projectDir: string; api: 1 };

export const stateFilePath = (projectDir: string): string => join(resolve(projectDir), "review", "out", "window.json");

const sameDir = (a: string, b: string): boolean =>
  process.platform === "win32" ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);

export function writeState(projectDir: string, s: WindowState): void {
  const path = stateFilePath(projectDir);
  mkdirSync(dirname(path), { recursive: true });
  const temp = join(dirname(path), `${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, JSON.stringify(s, null, 2) + "\n", { flag: "wx" });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

function readState(projectDir: string): WindowState | null {
  try {
    const raw = JSON.parse(readFileSync(stateFilePath(projectDir), "utf8")) as Partial<WindowState> | null;
    if (!raw || typeof raw !== "object") return null;
    if (!raw.port || !Number.isInteger(raw.port) || raw.port < 1 || raw.port > 65535) return null;
    if (!raw.pid || !Number.isInteger(raw.pid) || raw.pid < 1 || raw.pid > 0x7fffffff || raw.api !== 1) return null;
    if (typeof raw.startedAt !== "string" || typeof raw.projectDir !== "string") return null;
    return raw as WindowState;
  } catch {
    return null;
  }
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The state of a window that is really running: null when the file is missing or damaged, its pid is dead, or hello disagrees. */
export async function readLiveState(projectDir: string): Promise<WindowState | null> {
  const s = readState(projectDir);
  if (!s || !pidAlive(s.pid) || !sameDir(s.projectDir, projectDir)) return null;
  try {
    const res = await fetch(`http://127.0.0.1:${s.port}/api/v1/hello`, { redirect: "error", signal: AbortSignal.timeout(2_000) });
    if (!res.ok) return null;
    const hello = (await res.json()) as Partial<WindowState>;
    if (hello.pid !== s.pid || hello.port !== s.port || hello.startedAt !== s.startedAt || hello.api !== 1) return null;
    if (typeof hello.projectDir !== "string" || !sameDir(hello.projectDir, projectDir)) return null;
    return s;
  } catch {
    return null;
  }
}

/** Remove the file, but only when it still describes this window (a newer window may have replaced it). */
export function removeState(projectDir: string, only?: { pid: number; port: number }): void {
  if (only) {
    const s = readState(projectDir);
    if (s && (s.pid !== only.pid || s.port !== only.port)) return;
  }
  rmSync(stateFilePath(projectDir), { force: true });
}
