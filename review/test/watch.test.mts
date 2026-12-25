import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { PageBuild } from "../src/build.mts";
import type { FilmDoc } from "../src/film-types.ts";
import { shownFilm } from "../src/page/lookPreview.ts";
import { startServer } from "../src/server.mts";
import {
  EXPORT_TIMEOUT_MS,
  extractStderrLine,
  runExportChild,
  watchDirectoryTree,
  watchProject,
  type ChangeEvent,
} from "../src/watch.mts";
import {
  SAMPLE_NOTE,
  TEST_PROJECT,
  directorFixture,
  editLookOffset,
  editProjectLensFov,
  removeTempProject,
  tempProject,
} from "./helpers.mts";

const REVIEW_CLI = resolve(import.meta.dirname, "..", "review.mts");
const TEST_TIMEOUT = { timeout: 30_000 };
const emptyBundle = (hash: string) => ({ hash, js: new Uint8Array(), report: { arrow: false, holds: [] } });

type ServerState = {
  engineKey: string;
  bundleHash: string;
  error: string | null;
};

type EventStream = {
  next: (timeoutMs?: number) => Promise<ChangeEvent>;
  drain: () => ChangeEvent[];
  close: () => void;
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const waitFor = async (ready: () => boolean) => {
  const deadline = Date.now() + 4_000;
  while (!ready()) {
    assert.ok(Date.now() < deadline, "timed out waiting for watch event");
    await sleep(20);
  }
};

const cleanupTempProject = (dir: string): void => {
  try {
    removeTempProject(dir);
  } catch (err) {
    console.warn(`warning: failed to remove temp project ${dir}: ${err instanceof Error ? err.message : String(err)}`);
  }
};

const fetchState = async (url: string): Promise<ServerState> => {
  const res = await fetch(url + "/api/state");
  assert.equal(res.status, 200);
  return (await res.json()) as ServerState;
};

const openEvents = async (url: string, includeHistory = false): Promise<EventStream> => {
  const ac = new AbortController();
  const res = await fetch(url + "/api/events", { signal: ac.signal });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /^text\/event-stream\b/i);
  assert.ok(res.body, "SSE response has a body");

  const queue: ChangeEvent[] = [];
  const waiters: Array<(ev: ChangeEvent) => void> = [];

  const push = (ev: ChangeEvent): void => {
    const waiter = waiters.shift();
    if (waiter) {
      waiter(ev);
    } else {
      queue.push(ev);
    }
  };

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";

  const pump = async (): Promise<void> => {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        buf = buf.replace(/\r\n/g, "\n");
        let idx = buf.indexOf("\n\n");
        while (idx >= 0) {
          const block = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const dataLines: string[] = [];
          for (const line of block.split("\n")) {
            if (line.startsWith("data:")) {
              dataLines.push(line.slice("data:".length).trimStart());
            }
          }
          if (dataLines.length > 0) {
            const parsed = JSON.parse(dataLines.join("\n")) as ChangeEvent;
            // Film, error and notes tests assert ordering within their original stream.
            if (parsed.type === "history" && !includeHistory) continue;
            push(parsed);
          }
          idx = buf.indexOf("\n\n");
        }
      }
    } catch {
      // aborted on close
    }
  };
  void pump();

  return {
    next: (timeoutMs = 10_000): Promise<ChangeEvent> => {
      const queued = queue.shift();
      if (queued) return Promise.resolve(queued);
      return new Promise<ChangeEvent>((res, rej) => {
        const onEvent = (ev: ChangeEvent): void => {
          clearTimeout(timer);
          res(ev);
        };
        const timer = setTimeout(() => {
          const pos = waiters.indexOf(onEvent);
          if (pos >= 0) waiters.splice(pos, 1);
          rej(new Error(`timed out after ${timeoutMs} ms waiting for SSE event`));
        }, timeoutMs);
        waiters.push(onEvent);
      });
    },
    drain: (): ChangeEvent[] => queue.splice(0, queue.length),
    close: (): void => {
      ac.abort();
      void reader.cancel().catch(() => {});
    },
  };
};

const runChild = (args: string[], timeoutMs = 15_000): Promise<{ code: number | null; stdout: string; stderr: string }> =>
  new Promise((res, rej) => {
    const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      rej(new Error(`child timed out after ${timeoutMs} ms`));
    }, timeoutMs);
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      rej(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      res({ code, stdout, stderr });
    });
  });

const editFirstLookOffset = (blockingText: string, nextOffset: number): string =>
  editLookOffset(blockingText, nextOffset, 0);

const bundleIncludesBlocking = async (url: string): Promise<boolean> => {
  const res = await fetch(url + "/page.js");
  assert.equal(res.status, 200);
  const text = await res.text();
  return /^\s*\/\/ .*src[\\/]blocking\.ts$/m.test(text);
};

test("watchProject is exported as a function", () => {
  assert.equal(typeof watchProject, "function");
});

test("buildNow starts a build without the debounce and coalesces immediate reruns", TEST_TIMEOUT, async t => {
  const dir = tempProject(TEST_PROJECT, { name: "build-now" });
  let builds = 0;
  let rerun!: () => void;
  const second = new Promise<void>(resolve => { rerun = resolve; });
  const watcher = watchProject(dir, {
    rebuild: async () => {
      if (++builds === 2) rerun();
      return emptyBundle(String(builds));
    },
    dispose: async () => {},
  }, () => {}, { exportCommand: () => ({ command: process.execPath, args: ["-e", ""] }) });
  t.after(() => { watcher.close(); cleanupTempProject(dir); });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  watcher.buildNow();
  assert.equal(builds, 1);
  watcher.buildNow();
  watcher.buildNow();
  t.mock.timers.tick(199);
  assert.equal(builds, 1);
  // Let the child exit without advancing the debounce clock.
  await second;
  t.mock.timers.tick(500);
  assert.equal(builds, 2);
});

test("a standby child started before an edit exports the edited film", TEST_TIMEOUT, async t => {
  const dir = tempProject(TEST_PROJECT, { name: "standby-edit" });
  const ready: import("node:child_process").ChildProcess[] = [];
  const answers: string[] = [];
  const watcher = watchProject(dir, {
    rebuild: async () => emptyBundle("bundle"),
    dispose: async () => {},
  }, () => {}, {
    onStandbyReady(child) {
      ready.push(child);
      child.once("message", answer => answers.push((answer as { type: string }).type));
    },
  });
  t.after(() => { watcher.close(); cleanupTempProject(dir); });
  await waitFor(() => ready.length === 2);
  const { nextFov } = editProjectLensFov(dir);
  const check = await watcher.checkDraft({ kind: "dissolve", at: 2, from: [2, 0, 3], speed: 4, reach: 4 });
  assert.equal(check.ok, true);
  const exported = watcher.refresh();
  watcher.buildNow();
  const { film } = await exported;
  assert.equal(film.track.lensFov ?? film.track.camera.hFov, nextFov);
  assert.deepEqual(answers.slice(0, 2), ["check", "export"]);
  await waitFor(() => ready.length >= 4);
  watcher.close();
  await waitFor(() => ready.every(child => child.exitCode !== null || child.signalCode !== null));
});

test("a lost idle standby is replaced and a child lost on dispatch falls back to a fresh check", TEST_TIMEOUT, async t => {
  const dir = await directorFixture();
  const ready: import("node:child_process").ChildProcess[] = [];
  const watcher = watchProject(dir, {
    rebuild: async () => emptyBundle("bundle"),
    dispose: async () => {},
  }, () => {}, { onStandbyReady: child => ready.push(child) });
  t.after(() => { watcher.close(); cleanupTempProject(dir); });
  await waitFor(() => ready.length === 2);
  ready[0].kill();
  await waitFor(() => ready.length === 3);
  const checking = watcher.checkDraft({ kind: "zzz" });
  ready[1].kill();
  assert.deepEqual(await checking, { ok: false, reason: 'unknown kind "zzz"' });
  await waitFor(() => ready.length === 4);
});

test("buildNow absorbs the matching drafts notification and still builds an outside write", TEST_TIMEOUT, async t => {
  const dir = tempProject(TEST_PROJECT, { name: "build-draft" });
  mkdirSync(join(dir, "review/out"), { recursive: true });
  writeFileSync(join(dir, "review/out/film.json"), '{"engineKey":"test"}');
  let builds = 0;
  const watcher = watchProject(dir, {
    rebuild: async () => emptyBundle(String(++builds)),
    dispose: async () => {},
  }, () => {}, { exportCommand: () => ({ command: process.execPath, args: ["-e", ""] }) });
  t.after(() => { watcher.close(); cleanupTempProject(dir); });
  const path = join(dir, "review/drafts.json");
  writeFileSync(path, "[]");
  watcher.buildNow();
  await sleep(600);
  assert.equal(builds, 1);
  writeFileSync(path, "[ ]");
  await waitFor(() => builds === 2);
});

test("film event carries per-step timings", TEST_TIMEOUT, async (t) => {
  const dir = tempProject(TEST_PROJECT, { name: "watch-timing" });
  const events: ChangeEvent[] = [];
  let watcher: ReturnType<typeof watchProject> | undefined;
  t.after(() => {
    watcher?.close();
    cleanupTempProject(dir);
  });
  watcher = watchProject(dir, {
    rebuild: async () => emptyBundle("forced"),
    dispose: async () => {},
  }, event => events.push(event));
  const { film } = await watcher.refresh();
  const event = events.find(e => e.type === "film");
  assert.ok(event?.timings);
  for (const key of ["debounceMs", "exportMs", "bundleMs", "totalMs"] as const) {
    assert.ok(Number.isFinite(event.timings[key]) && event.timings[key] >= 0, key);
  }
  assert.ok(event.timings.totalMs >= event.timings.exportMs);
  assert.ok(event.timings.totalMs >= event.timings.bundleMs);
  for (const key of ["viewKey", "sceneKey", "fxKey", "walkKey"] as const) {
    assert.equal(typeof event[key], "string");
    assert.equal(event[key], film[key]);
  }
});

test("steady source events cannot postpone a new file indefinitely", TEST_TIMEOUT, async t => {
  const dir = mkdtempSync(join(tmpdir(), "watch-steady-"));
  let watcher: ReturnType<typeof watchProject> | undefined;
  t.after(() => {
    watcher?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(join(dir, "src"));
  const target = join(dir, "src/blocking.ts");
  writeFileSync(target, "before");
  watcher = watchProject(dir, {
    rebuild: async () => emptyBundle("test"),
    dispose: async () => {},
  }, () => {}, { exportCommand: () => ({ command: process.execPath, args: ["-e", ""] }) });
  writeFileSync(join(dir, "src/notes.tmp"), "keep");
  for (let i = 0; i < 15; i++) {
    await sleep(100);
    writeFileSync(target, String(i));
  }
  assert.ok(watcher.history.list().some(step => step.files.some(f => f.rel === "src/notes.tmp")));
});

test("the watcher rechecks new files after a save, even without another notification", TEST_TIMEOUT, async t => {
  const dir = mkdtempSync(join(tmpdir(), "watch-new-files-"));
  let watcher: ReturnType<typeof watchProject> | undefined;
  t.after(() => {
    watcher?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(join(dir, "src"));
  mkdirSync(join(dir, "review/out"), { recursive: true });
  writeFileSync(join(dir, "review/out/film.json"), '{"engineKey":"test"}');
  const target = join(dir, "src/blocking.ts");
  writeFileSync(target, "before");
  const events: ChangeEvent[] = [];
  watcher = watchProject(dir, {
    rebuild: async () => emptyBundle("test"),
    dispose: async () => {},
  }, event => events.push(event), {
    exportCommand: () => ({ command: process.execPath, args: ["-e", ""] }),
  });
  const temp = join(dir, "src/random-name");
  writeFileSync(temp, "after");
  // Force duplicate notifications before the rename, independent of the platform's event batching.
  watcher.history.observe(["src/random-name"]);
  watcher.history.observe(["src"]);
  renameSync(temp, target);
  writeFileSync(join(dir, "src/notes.tmp"), "keep");
  await waitFor(() => events.some(e => e.type === "film"));
  assert.deepEqual(events.filter(e => e.type === "error"), []);
  assert.deepEqual(watcher.history.list().map(s => s.files.map(f => f.rel)), [["src/notes.tmp"], ["src/blocking.ts"]]);
});

test("watched film files enter history; a drafts write emits requests and starts one export but is no history step", TEST_TIMEOUT, async () => {
  const dir = mkdtempSync(join(tmpdir(), "watch-history-"));
  const events: ChangeEvent[] = [];
  let watcher: ReturnType<typeof watchProject> | undefined;
  let exports = 0;
  try {
    mkdirSync(join(dir, "src/generated"), { recursive: true });
    mkdirSync(join(dir, "review/out"), { recursive: true });
    writeFileSync(join(dir, "review/out/film.json"), '{"engineKey":"test"}');
    watcher = watchProject(dir, {
      rebuild: async () => emptyBundle("test"),
      dispose: async () => {},
    }, event => events.push(event), {
      exportCommand: () => {
        exports++;
        return { command: process.execPath, args: ["-e", ""] };
      },
    });
    writeFileSync(join(dir, "src/generated/exposure.json"), "{}");
    writeFileSync(join(dir, "src/blocking.ts"), "// outside");
    await waitFor(() => events.some(e => e.type === "film"));
    assert.deepEqual(watcher.history.list().map(s => [s.who, s.label, s.files[0].rel]), [
      ["outside", "file changed outside the window", "src/blocking.ts"],
    ]);
    assert.ok(events.some(e => e.type === "history"));
    const previous = exports;
    events.length = 0;
    writeFileSync(join(dir, "review/drafts.json"), "[]");
    await waitFor(() => events.some(e => e.type === "requests") && exports > previous);
    await sleep(500);
    assert.equal(exports, previous + 1);
    assert.equal(watcher.history.list().length, 1, "a drafts write is not a history step: only the film file is");
  } finally {
    watcher?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("extractStderrLine skips Node MODULE_TYPELESS_PACKAGE_JSON warnings and returns the real error line", () => {
  const stderr = [
    "(node:12345) [MODULE_TYPELESS_PACKAGE_JSON] Warning: Module type of file:///C:/proj/src/motion.ts is not specified and it doesn't parse as CommonJS.",
    "Reparsing as ES module because module syntax was detected. This incurs a performance overhead.",
    'To eliminate this warning, add "type": "module" to C:\\proj\\package.json.',
    "(Use `node --trace-warnings ...` to show where the warning was created)",
    "C:\\proj\\src\\blocking.ts:42",
    "export const PATH = [",
    "                    ^",
    "SyntaxError: Unexpected end of input",
  ].join("\n");
  assert.equal(
    extractStderrLine(stderr),
    "C:\\proj\\src\\blocking.ts:42: SyntaxError: Unexpected end of input",
  );

  const nonFileErr = [
    "(node:12345) [MODULE_TYPELESS_PACKAGE_JSON] Warning: Module type of file:///C:/proj/src/motion.ts is not specified and it doesn't parse as CommonJS.",
    "Reparsing as ES module because module syntax was detected. This incurs a performance overhead.",
    'To eliminate this warning, add "type": "module" to C:\\proj\\package.json.',
    "(Use `node --trace-warnings ...` to show where the warning was created)",
    "Error: missing scene.json",
  ].join("\n");
  assert.equal(extractStderrLine(nonFileErr), "Error: missing scene.json");

  const oneLineWarn = [
    "(node:99) ExperimentalWarning: Type Stripping is an experimental feature",
    "(Use `node --trace-warnings ...` to show where the warning was created)",
    "file:///C:/proj/src/blocking.ts:10: bad value",
  ].join("\n");
  assert.equal(extractStderrLine(oneLineWarn), "file:///C:/proj/src/blocking.ts:10: bad value");
});

test(
  "a look change gives one film event with the same engine key and bundle hash",
  TEST_TIMEOUT,
  async (t) => {
    const p = tempProject(TEST_PROJECT, { name: "watch-look" });
    let s: Awaited<ReturnType<typeof startServer>> | undefined;
    let stream: EventStream | undefined;
    t.after(async () => {
      stream?.close();
      await s?.close();
      cleanupTempProject(p);
    });
    s = await startServer({ projectDir: p, res: "preview", open: false });
    stream = await openEvents(s.url);

    const before = await fetchState(s.url);
    const bundlesBlocking = await bundleIncludesBlocking(s.url);
    const blockingPath = join(p, "src", "blocking.ts");
    const orig = readFileSync(blockingPath, "utf8");
    writeFileSync(blockingPath, editFirstLookOffset(orig, 0.5), "utf8");

    const ev = await stream.next(10_000);
    assert.equal(ev.type, "film");
    assert.equal(ev.engineKey, before.engineKey);
    if (bundlesBlocking) {
      assert.notEqual(ev.bundleHash, before.bundleHash);
    } else {
      assert.equal(ev.bundleHash, before.bundleHash);
    }
    assert.equal(typeof ev.ms, "number");
    assert.ok(ev.ms >= 0 && ev.ms < 15_000, `expected ms < 15000, got ${ev.ms}`);

    await sleep(600);
    assert.deepEqual(stream.drain(), []);
  },
);

test("a lens change gives a film event with a new engine key", TEST_TIMEOUT, async (t) => {
  const p = tempProject(TEST_PROJECT, { name: "watch-lens" });
  let s: Awaited<ReturnType<typeof startServer>> | undefined;
  let stream: EventStream | undefined;
  t.after(async () => {
    stream?.close();
    await s?.close();
    cleanupTempProject(p);
  });
  s = await startServer({ projectDir: p, res: "preview", open: false });
  stream = await openEvents(s.url);

  const before = await fetchState(s.url);
  const bundlesBlocking = await bundleIncludesBlocking(s.url);
  editProjectLensFov(p);

  const ev = await stream.next(10_000);
  assert.equal(ev.type, "film");
  assert.notEqual(ev.engineKey, before.engineKey);
  if (bundlesBlocking) {
    assert.notEqual(ev.bundleHash, before.bundleHash);
  } else {
    assert.equal(ev.bundleHash, before.bundleHash);
  }

  const after = await fetchState(s.url);
  assert.equal(after.engineKey, ev.engineKey);
  assert.equal(after.bundleHash, ev.bundleHash);
  assert.equal(after.error, null);
});

test("a change to the picture code gives a new bundle hash", TEST_TIMEOUT, async (t) => {
  const p = tempProject(TEST_PROJECT, { name: "watch-bundle" });
  let s: Awaited<ReturnType<typeof startServer>> | undefined;
  let stream: EventStream | undefined;
  t.after(async () => {
    stream?.close();
    await s?.close();
    cleanupTempProject(p);
  });
  s = await startServer({ projectDir: p, res: "preview", open: false });
  stream = await openEvents(s.url);

  const before = await fetchState(s.url);
  const phonePath = join(p, "src", "phone.ts");
  const orig = readFileSync(phonePath, "utf8");
  writeFileSync(
    phonePath,
    `${orig}\n// watch test change\nexport const WATCH_TEST_TOKEN = ["watch", "changed"].join("-");\n`,
    "utf8",
  );

  const ev = await stream.next(10_000);
  assert.equal(ev.type, "film");
  assert.equal(ev.engineKey, before.engineKey);
  assert.notEqual(ev.bundleHash, before.bundleHash);

  const after = await fetchState(s.url);
  assert.equal(after.bundleHash, ev.bundleHash);
  assert.equal(after.error, null);
});

test(
  "a broken save gives an error event, then the next good save gives a film event; /api/film is the last good film throughout",
  TEST_TIMEOUT,
  async (t) => {
    const p = tempProject(TEST_PROJECT, { name: "watch-broken" });
    let s: Awaited<ReturnType<typeof startServer>> | undefined;
    let stream: EventStream | undefined;
    t.after(async () => {
      stream?.close();
      await s?.close();
      cleanupTempProject(p);
    });
    s = await startServer({ projectDir: p, res: "preview", open: false });
    stream = await openEvents(s.url);

    const before = await fetchState(s.url);
    const filmBeforeRes = await fetch(s.url + "/api/film");
    assert.equal(filmBeforeRes.status, 200);
    const filmBefore = await filmBeforeRes.text();

    const blockingPath = join(p, "src", "blocking.ts");
    const orig = readFileSync(blockingPath, "utf8");
    writeFileSync(blockingPath, "export const PATH: WP[] = [", "utf8");

    const errEv = await stream.next(10_000);
    assert.equal(errEv.type, "error");
    assert.match(errEv.message, /blocking\.ts/);
    assert.equal(errEv.message.includes("\n"), false);

    const filmDuringRes = await fetch(s.url + "/api/film");
    assert.equal(filmDuringRes.status, 200);
    assert.equal(await filmDuringRes.text(), filmBefore);

    const stateDuring = await fetchState(s.url);
    assert.match(stateDuring.error ?? "", /blocking\.ts/);

    writeFileSync(blockingPath, orig, "utf8");

    const okEv = await stream.next(10_000);
    assert.equal(okEv.type, "film");
    assert.equal(okEv.engineKey, before.engineKey);
    assert.equal(okEv.bundleHash, before.bundleHash);

    const stateAfter = await fetchState(s.url);
    assert.equal(stateAfter.error, null);
  },
);

test("ten saves within a second give at most two runs", TEST_TIMEOUT, async (t) => {
  const p = tempProject(TEST_PROJECT, { name: "watch-burst" });
  let s: Awaited<ReturnType<typeof startServer>> | undefined;
  let stream: EventStream | undefined;
  t.after(async () => {
    stream?.close();
    await s?.close();
    cleanupTempProject(p);
  });
  s = await startServer({ projectDir: p, res: "preview", open: false });
  stream = await openEvents(s.url);

  const blockingPath = join(p, "src", "blocking.ts");
  const orig = readFileSync(blockingPath, "utf8");

  const started = Date.now();
  for (let i = 1; i <= 10; i++) {
    writeFileSync(blockingPath, editFirstLookOffset(orig, Number((i * 0.05).toFixed(2))), "utf8");
    if (i < 10) await sleep(50);
  }
  const writeElapsed = Date.now() - started;
  assert.ok(writeElapsed < 1000, `expected 10 saves within 1 s, took ${writeElapsed} ms`);

  const filmEvents: ChangeEvent[] = [];
  const deadline = started + 5000;
  while (Date.now() < deadline) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    try {
      const ev = await stream.next(remaining);
      if (ev.type === "film") filmEvents.push(ev);
    } catch {
      break;
    }
  }
  assert.ok(
    filmEvents.length >= 1 && filmEvents.length <= 2,
    `expected 1 or 2 film runs, got ${filmEvents.length}`,
  );
});

test("a note done in a terminal reaches the page's event stream", TEST_TIMEOUT, async (t) => {
  const p = tempProject(TEST_PROJECT, { name: "watch-notes" });
  let s: Awaited<ReturnType<typeof startServer>> | undefined;
  let stream: EventStream | null = null;
  t.after(async () => {
    stream?.close();
    await s?.close();
    cleanupTempProject(p);
  });
  s = await startServer({ projectDir: p, res: "preview", open: false });

  const createdRes = await fetch(s.url + "/api/notes", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ note: SAMPLE_NOTE }),
  });
  assert.equal(createdRes.status, 201);

  // Let the POST's notes.json write settle before listening for the CLI update.
  await sleep(400);
  stream = await openEvents(s.url);

  const cli = await runChild([REVIEW_CLI, "notes", p, "--done", "1", "x"]);
  assert.equal(cli.code, 0, `review.mts notes failed: ${cli.stderr}`);

  const ev = await stream.next(10_000);
  assert.equal(ev.type, "notes");

  const listRes = await fetch(s.url + "/api/notes");
  assert.equal(listRes.status, 200);
  const list = (await listRes.json()) as { notes: Array<{ id: number; status: string; reply: string | null }> };
  assert.equal(list.notes.length, 1);
  assert.equal(list.notes[0].status, "done");
  assert.equal(list.notes[0].reply, "x");
});

test("/api/events enforces Host and Origin checks", TEST_TIMEOUT, async (t) => {
  const p = tempProject(TEST_PROJECT, { name: "watch-sec" });
  let s: Awaited<ReturnType<typeof startServer>> | undefined;
  t.after(async () => {
    await s?.close();
    cleanupTempProject(p);
  });
  s = await startServer({ projectDir: p, res: "preview", open: false });
  const port = Number(new URL(s.url).port);

  const evilHostStatus = await new Promise<number>((res, rej) => {
    const req = httpRequest(
      {
        hostname: "127.0.0.1",
        port,
        method: "GET",
        path: "/api/events",
        headers: { Host: "evil.example" },
      },
      (response) => {
        response.resume();
        res(response.statusCode ?? 0);
      },
    );
    req.on("error", rej);
    req.end();
  });
  assert.equal(evilHostStatus, 403);

  const evilOrigin = await fetch(s.url + "/api/events", {
    headers: { origin: "http://evil.example" },
  });
  assert.equal(evilOrigin.status, 403);
});

test("a hung export times out at start-up and during watching without freezing later saves", TEST_TIMEOUT, async (t) => {
  assert.equal(EXPORT_TIMEOUT_MS, 60_000);
  const p = tempProject(TEST_PROJECT, { name: "watch-hang" });
  let shouldHang = true;
  let s: Awaited<ReturnType<typeof startServer>> | undefined;
  let stream: EventStream | undefined;
  t.after(async () => {
    stream?.close();
    await s?.close();
    cleanupTempProject(p);
  });
  s = await startServer({
    projectDir: p,
    res: "preview",
    open: false,
    // Long enough that the real export below finishes on a slow Windows runner (one timed out at 400 ms),
    // short enough that the hung ones still time out well inside the test's limit.
    exportTimeoutMs: 3000,
    exportCommand: (dir) =>
      shouldHang
        ? { command: process.execPath, args: ["-e", "setTimeout(() => {}, 30000)"] }
        : { command: process.execPath, args: [REVIEW_CLI, "export", dir] },
  });
  stream = await openEvents(s.url);

  const atStart = await fetchState(s.url);
  assert.match(atStart.error ?? "", /^the film export timed out after /);

  // Trigger a hung export while watching: emits an error event and does not freeze.
  const blockingPath = join(p, "src", "blocking.ts");
  const orig = readFileSync(blockingPath, "utf8");
  writeFileSync(blockingPath, editFirstLookOffset(orig, 0.25), "utf8");

  const hangEv = await stream.next(10_000);
  assert.equal(hangEv.type, "error");
  assert.match(hangEv.message, /^the film export timed out after /);

  // Next save with a working export succeeds and recovers. Windows can report the first save twice, so a
  // second hung run may still report its timeout first: skip those, but only timeouts, and only a few.
  shouldHang = false;
  writeFileSync(blockingPath, editFirstLookOffset(orig, 0.5), "utf8");

  let okEv = await stream.next(10_000);
  for (let late = 0; okEv.type === "error" && late < 3; late++) {
    assert.match(okEv.message, /^the film export timed out after /);
    okEv = await stream.next(10_000);
  }
  assert.equal(okEv.type, "film");
  const after = await fetchState(s.url);
  assert.equal(after.error, null);
});

test("runExportChild ignores stdout and keeps only the last 64 KB of stderr", TEST_TIMEOUT, async () => {
  await assert.rejects(
    runExportChild(process.cwd(), {
      timeoutMs: 5000,
      exportCommand: () => ({
        command: process.execPath,
        args: [
          "-e",
          'process.stdout.write("x".repeat(200000)); process.stderr.write("early.ts:1\\n" + "a".repeat(80000) + "\\nlate_tail.ts:42: tail boom\\n"); process.exit(1);',
        ],
      }),
    }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /late_tail\.ts:42/);
      assert.equal(err.message.includes("early.ts"), false);
      return true;
    },
  );
});

test(
  "renaming src away and back re-attaches the watcher so a later look change emits a film event",
  TEST_TIMEOUT,
  async (t) => {
    const p = tempProject(TEST_PROJECT, { name: "watch-rename" });
    let s: Awaited<ReturnType<typeof startServer>> | undefined;
    let stream: EventStream | undefined;
    t.after(async () => {
      stream?.close();
      await s?.close();
      cleanupTempProject(p);
    });
    s = await startServer({ projectDir: p, res: "preview", open: false });
    stream = await openEvents(s.url);

    const srcDir = join(p, "src");
    const awayDir = join(p, "src_away");
    renameSync(srcDir, awayDir);

    const lostEv = await stream.next(10_000);
    assert.equal(lostEv.type, "error");
    assert.equal(lostEv.message, "stopped watching src: watching again when it is back");

    await sleep(250);
    renameSync(awayDir, srcDir);

    const recoveredEv = await stream.next(10_000);
    assert.equal(recoveredEv.type, "film");

    const blockingPath = join(p, "src", "blocking.ts");
    const orig = readFileSync(blockingPath, "utf8");
    writeFileSync(blockingPath, editFirstLookOffset(orig, 0.75), "utf8");

    const editEv = await stream.next(10_000);
    assert.equal(editEv.type, "film");
  },
);

test(
  "a save that leaves the exported film JSON byte for byte identical sends no film event",
  TEST_TIMEOUT,
  async (t) => {
    const p = tempProject(TEST_PROJECT, { name: "watch-noop" });
    let s: Awaited<ReturnType<typeof startServer>> | undefined;
    let stream: EventStream | undefined;
    t.after(async () => {
      stream?.close();
      await s?.close();
      cleanupTempProject(p);
    });
    s = await startServer({ projectDir: p, res: "preview", open: false });
    stream = await openEvents(s.url, true);

    const blockingPath = join(p, "src", "blocking.ts");
    const orig = readFileSync(blockingPath, "utf8");
    writeFileSync(blockingPath, `${orig}\n// comment that changes nothing in film.json\n`, "utf8");

    // No film event; the pages are told only that the film files' versions moved (they refresh the film's sourceVersions).
    // "versions" comes once the export and the page bundle are done, which can take over a second on a CI runner: wait
    // for it rather than for a fixed time, then make sure nothing (a film event) follows.
    const seen = [await stream.next(10_000), await stream.next(10_000)];
    await sleep(500);
    assert.deepEqual([...seen, ...stream.drain()], [{ type: "history" }, { type: "versions" }]);

    const tmpFile = join(p, "src", "editor-scratch.tmp");
    writeFileSync(tmpFile, "temp", "utf8");
    rmSync(tmpFile, { force: true });

    await sleep(1200);
    assert.deepEqual(stream.drain(), []);

    // A real look change still emits a film event.
    writeFileSync(blockingPath, editFirstLookOffset(orig, 0.45), "utf8");
    assert.equal((await stream.next()).type, "history");
    const ev = await stream.next(10_000);
    assert.equal(ev.type, "film");
  },
);

test("a change during a run starts exactly one more run", TEST_TIMEOUT, async (t) => {
  const p = tempProject(TEST_PROJECT, { name: "watch-midrun" });
  const runReleaseResolvers: Array<() => void> = [];
  let watcher: ReturnType<typeof watchProject> | undefined;
  t.after(() => {
    while (runReleaseResolvers.length > 0) {
      runReleaseResolvers.shift()!();
    }
    watcher?.close();
    cleanupTempProject(p);
  });

  const initialExport = await runExportChild(p);
  const events: ChangeEvent[] = [];
  const eventWaiters: Array<() => void> = [];

  let startedRuns = 0;
  let inFlight = 0;
  let maxConcurrent = 0;
  const runStartedWaiters: Array<(n: number) => void> = [];

  const waitForRunStart = (targetCount: number, timeoutMs = 10_000): Promise<void> => {
    if (startedRuns >= targetCount) return Promise.resolve();
    return new Promise<void>((res, rej) => {
      const timer = setTimeout(() => {
        rej(new Error(`timed out waiting for run #${targetCount} to start`));
      }, timeoutMs);
      const check = (n: number): void => {
        if (n >= targetCount) {
          clearTimeout(timer);
          res();
        } else {
          runStartedWaiters.push(check);
        }
      };
      runStartedWaiters.push(check);
    });
  };

  const waitForFilmCount = (targetCount: number, timeoutMs = 10_000): Promise<void> => {
    const count = () => events.filter((e) => e.type === "film").length;
    if (count() >= targetCount) return Promise.resolve();
    return new Promise<void>((res, rej) => {
      const timer = setTimeout(() => {
        rej(new Error(`timed out waiting for ${targetCount} film events (have ${count()})`));
      }, timeoutMs);
      const check = (): void => {
        if (count() >= targetCount) {
          clearTimeout(timer);
          res();
        } else {
          eventWaiters.push(check);
        }
      };
      eventWaiters.push(check);
    });
  };

  const controllableBuild: PageBuild = {
    rebuild: async () => {
      startedRuns += 1;
      inFlight += 1;
      if (inFlight > maxConcurrent) maxConcurrent = inFlight;
      const num = startedRuns;
      while (runStartedWaiters.length > 0) {
        runStartedWaiters.shift()!(num);
      }
      await new Promise<void>((res) => {
        runReleaseResolvers.push(res);
      });
      inFlight -= 1;
      return emptyBundle("fixed-bundle-hash");
    },
    dispose: async () => {},
  };

  watcher = watchProject(
    p,
    controllableBuild,
    (ev) => {
      events.push(ev);
      while (eventWaiters.length > 0) {
        eventWaiters.shift()!();
      }
    },
    {
      initialFilmJson: initialExport.json,
      initialBundleHash: "fixed-bundle-hash",
    },
  );

  const blockingPath = join(p, "src", "blocking.ts");
  const orig = readFileSync(blockingPath, "utf8");

  // Trigger run #1 and hold it in flight via controllableBuild.rebuild().
  writeFileSync(blockingPath, editFirstLookOffset(orig, 0.2), "utf8");
  await waitForRunStart(1);
  assert.equal(startedRuns, 1);
  assert.equal(maxConcurrent, 1);

  // Wait until run #1's export has written o = 0.2 while rebuild #1 keeps run #1 in flight.
  const filmJsonPath = join(p, "review", "out", "film.json");
  const exportDeadline = Date.now() + 10_000;
  while (readFileSync(filmJsonPath).equals(initialExport.json)) {
    if (Date.now() >= exportDeadline) {
      throw new Error("timed out waiting for run #1 export to finish");
    }
    await sleep(25);
  }

  // Make three edits while run #1 is still in flight.
  writeFileSync(blockingPath, editFirstLookOffset(orig, 0.3), "utf8");
  await sleep(30);
  writeFileSync(blockingPath, editFirstLookOffset(orig, 0.4), "utf8");
  await sleep(30);
  writeFileSync(blockingPath, editFirstLookOffset(orig, 0.5), "utf8");
  await sleep(150);

  // Still only run #1 has started (never two at once).
  assert.equal(startedRuns, 1);
  assert.equal(maxConcurrent, 1);

  // Release run #1 -> exactly one more run (#2) must start after it.
  runReleaseResolvers.shift()!();
  await waitForRunStart(2);
  assert.equal(startedRuns, 2);
  assert.equal(maxConcurrent, 1);

  runReleaseResolvers.shift()!();
  await waitForFilmCount(2);

  await sleep(800);
  assert.equal(startedRuns, 2);
  assert.equal(maxConcurrent, 1);
  assert.equal(events.filter((e) => e.type === "film").length, 2);
});

test("watchDirectoryTree keeps firing across atomic renames, subsequent writes, and nested subdirectories", TEST_TIMEOUT, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "watch-tree-"));
  const genDir = join(root, "generated");
  mkdirSync(genDir, { recursive: true });
  const target = join(root, "blocking.ts");
  writeFileSync(target, "export const A = 1;\n", "utf8");
  writeFileSync(join(genDir, "exposure.json"), '{"ev":[],"wb":[]}\n', "utf8");

  const seen: string[] = [];
  let handle: ReturnType<typeof watchDirectoryTree> | undefined;
  t.after(() => {
    handle?.close();
    rmSync(root, { recursive: true, force: true });
  });

  handle = watchDirectoryTree(
    root,
    (name) => {
      if (name) seen.push(name.replace(/\\/g, "/"));
    },
    () => {},
  );

  const waitForMatch = async (pred: (name: string) => boolean, label: string): Promise<void> => {
    const deadline = Date.now() + 5_000;
    while (!seen.some(pred)) {
      assert.ok(Date.now() < deadline, `timed out waiting for watch event: ${label} (seen: ${seen.join(", ")})`);
      await sleep(20);
    }
  };

  // Atomic replace #1 (matches editBlocking / POST /api/background & POST /api/shape).
  const tmp1 = join(root, ".blocking.1.tmp");
  writeFileSync(tmp1, "export const A = 2;\n", "utf8");
  renameSync(tmp1, target);
  await waitForMatch((n) => n === "blocking.ts", "atomic replace #1");
  seen.length = 0;

  // Atomic replace #2 (must still fire after inode changed on #1).
  const tmp2 = join(root, ".blocking.2.tmp");
  writeFileSync(tmp2, "export const A = 3;\n", "utf8");
  renameSync(tmp2, target);
  await waitForMatch((n) => n === "blocking.ts", "atomic replace #2");
  seen.length = 0;

  // Plain writeFileSync after atomic replace (matches renderServer test after POST /api/shape).
  writeFileSync(target, "export const A = 4;\n", "utf8");
  await waitForMatch((n) => n === "blocking.ts", "writeFileSync after atomic replace");
  seen.length = 0;

  // Pre-existing subdirectory change.
  writeFileSync(join(genDir, "exposure.json"), '{"ev":[0],"wb":[]}\n', "utf8");
  await waitForMatch((n) => n === "generated/exposure.json", "nested subdirectory write");
  seen.length = 0;

  // Newly created subdirectory + file inside it.
  const subDir = join(root, "extra");
  mkdirSync(subDir);
  await waitForMatch((n) => n === "extra", "new subdirectory created");
  seen.length = 0;
  writeFileSync(join(subDir, "item.ts"), "export const X = 1;\n", "utf8");
  await waitForMatch((n) => n === "extra/item.ts", "write inside newly created subdirectory");
});

test("saving a look sends one film event with the film's own keys and the look's new key", { timeout: 60_000 }, async (t) => {
  const p = await directorFixture();
  let s: Awaited<ReturnType<typeof startServer>> | undefined;
  let stream: EventStream | undefined;
  t.after(async () => {
    stream?.close();
    await s?.close();
    cleanupTempProject(p);
  });
  const file = join(p, "src/looks/blue.json");
  const look = (fall: number) => JSON.stringify({ format: "splat-walkthrough-look", version: 1, id: "blue", name: "Blue", view: 4,
    effects: [{ kind: "night", fall }] });
  mkdirSync(join(p, "src/looks"));
  writeFileSync(file, look(2));
  s = await startServer({ projectDir: p, res: "preview", open: false });
  const film = async () => (await fetch(s!.url + "/api/film")).json() as Promise<FilmDoc>;
  const before = await film();
  stream = await openEvents(s.url);
  writeFileSync(file, look(3));
  const ev = await stream.next(20_000);
  assert.equal(ev.type, "film");
  const after = await film();
  for (const key of ["engineKey", "compileKey", "viewKey", "sceneKey", "walkKey", "fxKey"] as const) {
    assert.equal(ev[key], before[key], key);
    assert.equal(after[key], before[key], key);
  }
  assert.notEqual(after.looks![0].fxKey, before.looks![0].fxKey);
});

test("a new look can be previewed at once, and its undo step is its own, below a film edit made right after it", { timeout: 60_000 }, async (t) => {
  const p = await directorFixture();
  let s: Awaited<ReturnType<typeof startServer>> | undefined;
  let stream: EventStream | undefined;
  t.after(async () => {
    stream?.close();
    await s?.close();
    cleanupTempProject(p);
  });
  const saveLook = (id: string) => writeFileSync(join(p, `src/looks/${id}.json`), JSON.stringify({
    format: "splat-walkthrough-look", version: 1, id, name: id, view: 4, effects: [{ kind: "night", fall: 2 }] }));
  s = await startServer({ projectDir: p, res: "preview", open: false });
  const film = async () => (await fetch(s!.url + "/api/film")).json() as Promise<FilmDoc>;
  const steps = async () => {
    const got = await (await fetch(s!.url + "/api/v1/history")).json() as { steps: { files: { rel: string }[] }[] };
    return got.steps.map(step => step.files.map(f => f.rel));
  };
  const before = await film();
  const blocking = join(p, "src/blocking.ts");
  const source = readFileSync(blocking, "utf8");
  stream = await openEvents(s.url);

  // The history holds a file it has not seen before; the window must not wait for that.
  mkdirSync(join(p, "src/looks"));
  saveLook("blue");
  assert.equal((await stream.next(20_000)).type, "film");
  const after = await film();
  assert.equal(after.looks!.find(l => l.id === "blue")?.problem, null);
  assert.notEqual(shownFilm(after, "blue").fxKey, after.fxKey);
  assert.equal(after.fxKey, before.fxKey);
  assert.deepEqual(after.drafts, before.drafts);
  assert.equal(readFileSync(blocking, "utf8"), source);
  assert.deepEqual(await steps(), [["src/looks/blue.json"]]);

  // A film edit inside the hold: the look is filed first, so undo takes back the edit and keeps the look.
  saveLook("dusk");
  writeFileSync(blocking, source + "// edited\n");
  const deadline = Date.now() + 10_000;
  while ((await steps()).length < 3 && Date.now() < deadline) await sleep(50);
  assert.deepEqual(await steps(), [["src/blocking.ts"], ["src/looks/dusk.json"], ["src/looks/blue.json"]]);
});

test("rapid atomic edits from another process give no error event, and the last one is built and in the history", TEST_TIMEOUT, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "watch-race-"));
  mkdirSync(join(dir, "src"));
  mkdirSync(join(dir, "review/out"), { recursive: true });
  writeFileSync(join(dir, "review/out/film.json"), '{"engineKey":"test"}');
  const target = join(dir, "src/blocking.ts");
  writeFileSync(target, "0");
  const errors: string[] = [];
  let built = "";
  const watcher = watchProject(dir, {
    rebuild: async () => {
      built = readFileSync(target, "utf8");
      return emptyBundle(built);
    },
    dispose: async () => {},
  }, event => { if (event.type === "error") errors.push(event.message); }, {
    exportCommand: () => ({ command: process.execPath, args: ["-e", ""] }),
  });
  t.after(() => { watcher.close(); rmSync(dir, { recursive: true, force: true }); });
  // The writer must be another process: this one's own edits cannot land while the watcher is reading.
  const edits = 300;
  const filmEdit = pathToFileURL(resolve(import.meta.dirname, "../src/filmEdit.mts")).href;
  const writer = spawn(process.execPath, ["--input-type=module", "-e", `
    import { editProjectFile } from ${JSON.stringify(filmEdit)};
    for (let i = 1; i <= ${edits}; i++) editProjectFile(process.argv[1], "src/blocking.ts", () => String(i));
  `, dir], { stdio: ["ignore", "ignore", "inherit"] });
  t.after(() => { writer.kill(); });
  const [code] = await once(writer, "exit");
  assert.equal(code, 0);
  await waitFor(() => built === String(edits));
  const last = watcher.history.list().flatMap(step => step.files).find(file => file.rel === "src/blocking.ts");
  assert.equal(last?.after, createHash("sha256").update(String(edits)).digest("hex"));
  assert.deepEqual(errors, []);
});

test("air map changes and removal notify the view without exporting a film", TEST_TIMEOUT, async t => {
  const dir = tempProject(TEST_PROJECT, { name: "watch-air" });
  t.after(() => cleanupTempProject(dir));
  const events: ChangeEvent[] = [];
  let builds = 0;
  const watcher = watchProject(dir, {
    rebuild: async () => { builds++; return emptyBundle("same"); }, dispose: async () => {},
  }, e => events.push(e), { exportCommand: () => ({ command: process.execPath, args: ["-e", ""] }) });
  t.after(() => watcher.close());
  const file = join(dir, "public", "air.json");
  for (const v of ["{}", '{"version":1}', null]) {
    if (v === null) rmSync(file);
    else writeFileSync(file, v);
    await waitFor(() => events.some(e => e.type === "air"));
    assert.deepEqual(events.splice(0), [{ type: "air" }]);
  }
  assert.equal(builds, 0);
});
