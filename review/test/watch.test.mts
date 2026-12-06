import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { join, resolve } from "node:path";
import { startServer } from "../src/server.mts";
import { watchProject, type ChangeEvent } from "../src/watch.mts";
import { SAMPLE_NOTE, TEST_PROJECT, removeTempProject, tempProject } from "./helpers.mts";

const REVIEW_CLI = resolve(import.meta.dirname, "..", "review.mts");
const skipMsg = TEST_PROJECT ? undefined : "set REVIEW_TEST_PROJECT to a project folder";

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

const openEvents = async (url: string): Promise<EventStream> => {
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

const runChild = (args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> =>
  new Promise((res, rej) => {
    const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", rej);
    child.on("close", (code) => {
      res({ code, stdout, stderr });
    });
  });

const editFirstLookOffset = (blockingText: string, nextOffset: number): string => {
  const re = /(export const LOOKS\b[\s\S]*?"o"\s*:\s*)(-?\d+(?:\.\d+)?)/;
  const match = re.exec(blockingText);
  assert.ok(match, 'expected LOOKS with an "o" field in src/blocking.ts');
  return blockingText.replace(re, `$1${nextOffset}`);
};

test("watchProject is exported as a function", () => {
  assert.equal(typeof watchProject, "function");
});

test(
  "a look change gives one film event with the same engine key and bundle hash",
  { skip: skipMsg },
  async () => {
    const p = tempProject(TEST_PROJECT!, { name: "watch-look" });
    const s = await startServer({ projectDir: p, res: "preview", open: false });
    const stream = await openEvents(s.url);
    try {
      const before = await fetchState(s.url);
      const blockingPath = join(p, "src", "blocking.ts");
      const orig = readFileSync(blockingPath, "utf8");
      writeFileSync(blockingPath, editFirstLookOffset(orig, 0.5), "utf8");

      const ev = await stream.next(10_000);
      assert.equal(ev.type, "film");
      assert.equal(ev.engineKey, before.engineKey);
      assert.equal(ev.bundleHash, before.bundleHash);
      assert.equal(typeof ev.ms, "number");
      assert.ok(ev.ms >= 0 && ev.ms < 3000, `expected ms < 3000, got ${ev.ms}`);

      await sleep(600);
      assert.deepEqual(stream.drain(), []);
    } finally {
      stream.close();
      await s.close();
      cleanupTempProject(p);
    }
  },
);

test("a lens change gives a film event with a new engine key", { skip: skipMsg }, async () => {
  const p = tempProject(TEST_PROJECT!, { name: "watch-lens" });
  const s = await startServer({ projectDir: p, res: "preview", open: false });
  const stream = await openEvents(s.url);
  try {
    const before = await fetchState(s.url);
    const blockingPath = join(p, "src", "blocking.ts");
    const orig = readFileSync(blockingPath, "utf8");
    const updated = orig.replace(/export const LENS_HFOV\s*=\s*[\d.]+;/, "export const LENS_HFOV = 70;");
    assert.notEqual(updated, orig, "expected LENS_HFOV export in src/blocking.ts");
    writeFileSync(blockingPath, updated, "utf8");

    const ev = await stream.next(10_000);
    assert.equal(ev.type, "film");
    assert.notEqual(ev.engineKey, before.engineKey);
    assert.equal(ev.bundleHash, before.bundleHash);

    const after = await fetchState(s.url);
    assert.equal(after.engineKey, ev.engineKey);
    assert.equal(after.error, null);
  } finally {
    stream.close();
    await s.close();
    cleanupTempProject(p);
  }
});

test("a change to the picture code gives a new bundle hash", { skip: skipMsg }, async () => {
  const p = tempProject(TEST_PROJECT!, { name: "watch-bundle" });
  const s = await startServer({ projectDir: p, res: "preview", open: false });
  const stream = await openEvents(s.url);
  try {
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
  } finally {
    stream.close();
    await s.close();
    cleanupTempProject(p);
  }
});

test(
  "a broken save gives an error event, then the next good save gives a film event; /api/film is the last good film throughout",
  { skip: skipMsg },
  async () => {
    const p = tempProject(TEST_PROJECT!, { name: "watch-broken" });
    const s = await startServer({ projectDir: p, res: "preview", open: false });
    const stream = await openEvents(s.url);
    try {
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
    } finally {
      stream.close();
      await s.close();
      cleanupTempProject(p);
    }
  },
);

test("ten saves within a second give at most two runs", { skip: skipMsg }, async () => {
  const p = tempProject(TEST_PROJECT!, { name: "watch-burst" });
  const s = await startServer({ projectDir: p, res: "preview", open: false });
  const stream = await openEvents(s.url);
  try {
    const blockingPath = join(p, "src", "blocking.ts");
    const orig = readFileSync(blockingPath, "utf8");

    const started = Date.now();
    for (let i = 1; i <= 10; i++) {
      writeFileSync(blockingPath, editFirstLookOffset(orig, Number((i * 0.05).toFixed(2))), "utf8");
      if (i < 10) await sleep(80);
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
  } finally {
    stream.close();
    await s.close();
    cleanupTempProject(p);
  }
});

test("a note done in a terminal reaches the page's event stream", { skip: skipMsg }, async () => {
  const p = tempProject(TEST_PROJECT!, { name: "watch-notes" });
  const s = await startServer({ projectDir: p, res: "preview", open: false });
  let stream: EventStream | null = null;
  try {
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
  } finally {
    stream?.close();
    await s.close();
    cleanupTempProject(p);
  }
});

test("/api/events enforces Host and Origin checks", { skip: skipMsg }, async () => {
  const p = tempProject(TEST_PROJECT!, { name: "watch-sec" });
  const s = await startServer({ projectDir: p, res: "preview", open: false });
  const port = Number(new URL(s.url).port);
  try {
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
  } finally {
    await s.close();
    cleanupTempProject(p);
  }
});
