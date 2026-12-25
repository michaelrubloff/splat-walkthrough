import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { createPageBuild, reviewEngineKind } from "../src/build.mts";
import { startServer } from "../src/server.mts";
import {
  REVIEW_THREE_REVISION,
  SAMPLE_NOTE,
  SPARK_FIXTURE,
  TEST_PROJECT,
  removeProjectNodeModules,
  removeTempProject,
  replaceEffectsExport,
  stripBackgroundExport,
  tempProject,
} from "./helpers.mts";

const TEST_BG = process.env.REVIEW_TEST_BG || undefined;
const REVIEW_CLI = resolve(import.meta.dirname, "..", "review.mts");
const TEST_TIMEOUT = { timeout: 30_000 };

test("keeper forwards the URL, hooks, title and focus while /app serves the review page", TEST_TIMEOUT, async t => {
  const root = tempProject(TEST_PROJECT);
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  t.after(async () => {
    await server?.close();
    cleanupTempProject(root);
  });
  server = await startServer({
    projectDir: root, res: "preview", open: false,
    pageBuild: {
      async rebuild() {
        return { hash: "page", js: Buffer.from("page"), report: { arrow: false, holds: [] },
          worker: { hash: "worker", js: Buffer.from("worker") } };
      },
      async dispose() {},
    },
  });
  const location = new URL("/?timing=1&workers=0#test", server.url);
  const get = (url: URL) => fetch(url, { signal: t.signal });
  const rootResponse = await get(location);
  const html = await rootResponse.text();
  assert.match(html, /<iframe\b[^>]*allow="fullscreen; autoplay; clipboard-read; clipboard-write"/);
  assert.doesNotMatch(html, /src="page.js"|@sparkjsdev|@project/);
  const events: Record<string, () => void> = {};
  const addEventListener = (key: string, fn: () => void) => { events[key] = fn; };
  let focused = 0;
  const child = { title: "Initial", querySelector: () => ({}) };
  const frame = {
    src: "", contentWindow: {}, contentDocument: child, addEventListener, focus: () => focused++,
  };
  const document = { title: "", querySelector: () => frame };
  const window: Record<string, unknown> = { location, document, addEventListener };
  class MutationObserver {
    constructor(fn: () => void) { events.changed = fn; }
    observe() {}
    disconnect() {}
  }
  runInNewContext(/<script>([\s\S]*?)<\/script>/.exec(html)![1],
    { window, document, location, MutationObserver }, { timeout: 1000 });
  assert.equal(frame.src, "/app?timing=1&workers=0#test");
  assert.equal(window.__review, undefined);
  const hook = { state: () => "ok" };
  const config = { res: "1080p" };
  frame.contentWindow = { __review: hook, __REVIEW__: config };
  events.load();
  assert.equal(window.__review, hook);
  assert.equal(window.__REVIEW__, config);
  assert.equal(document.title, child.title);
  child.title = "Film - review";
  events.changed();
  assert.equal(document.title, child.title);
  events.focus();
  assert.equal(focused, 2);
  frame.contentWindow = {};
  assert.equal(window.__review, undefined);
  const app = new URL(frame.src, location);
  const page = await get(app);
  for (const response of [rootResponse, page]) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("content-security-policy"), "frame-ancestors 'self'");
    assert.equal(response.headers.get("x-frame-options"), "SAMEORIGIN");
  }
  const body = await page.text();
  assert.match(body, /window\.__REVIEW__ = /);
  assert.match(body, /src="page.js"/);
  assert.match(body, /href="page.css"/);
  for (const path of ["page.js", "page.css", "scan/scene.ply", "api/state", "scan-worker.js?v=worker"]) {
    const asset = await get(new URL(path, app));
    assert.equal(asset.status, 200, path);
    await asset.body?.cancel();
  }
});

test("worker-only rebuilds serve the current script and hash without changing the page", TEST_TIMEOUT, async t => {
  const p = tempProject(TEST_PROJECT);
  let running: Awaited<ReturnType<typeof startServer>> | undefined;
  t.after(async () => {
    await running?.close();
    cleanupTempProject(p);
  });
  const entry = join(p, "src", "plyWorker.ts");
  writeFileSync(entry, "first");
  const server = await startServer({
    projectDir: p, res: "preview", open: false,
    pageBuild: {
      async rebuild() {
        const hash = existsSync(entry) && readFileSync(entry, "utf8");
        return {
          hash: "page", js: Buffer.from("page"), report: { arrow: false, holds: [] },
          worker: hash ? { hash, js: Buffer.from("script-" + hash) } : undefined,
        };
      },
      async dispose() {},
    },
  });
  running = server;
  const get = (path: string) => fetch(server.url + path, { signal: t.signal });
  const state = async () => (await (await get("/api/state")).json()) as Record<string, string>;
  const initial = await state();
  assert.equal(initial.scanWorkerHash, "first");
  const script = "/scan-worker.js?v=first";
  const response = await get(script);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/javascript; charset=utf-8");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(await response.text(), "script-first");
  for (const next of ["second", undefined]) {
    if (next) writeFileSync(entry, next);
    else unlinkSync(entry);
    const deadline = Date.now() + 8000;
    while ((await state()).scanWorkerHash !== next && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const current = await state();
    assert.equal(current.scanWorkerHash, next);
    assert.equal(current.bundleHash, initial.bundleHash);
    assert.equal("scanWorkerHash" in current, !!next);
    const res = await get(script);
    if (next) assert.equal(await res.text(), "script-second");
    else assert.equal(res.status, 404);
    assert.equal(await (await get("/page.js")).text(), "page");
  }
});

test("scan stamps reflect a changed or removed scan without a film export", TEST_TIMEOUT, async (t) => {
  const p = tempProject(TEST_PROJECT, { name: "fresh-stamps" });
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  t.after(async () => {
    await server?.close();
    cleanupTempProject(p);
  });
  rmSync(join(p, "public"), { recursive: true });
  mkdirSync(join(p, "public"));
  const file = join(p, "public", "scene.ply");
  writeFileSync(file, "first");
  server = await startServer({ projectDir: p, res: "1080p", open: false });
  const get = async (path: string) => {
    const res = await fetch(server!.url + "/api/" + path);
    assert.equal(res.status, 200);
    return res.json() as Promise<Record<string, string>>;
  };
  const state = await get("state"), doc = await get("film");
  for (const key of ["viewKey", "sceneKey", "fxKey", "walkKey"]) {
    assert.ok(state[key]);
    assert.equal(state[key], doc[key]);
  }
  const stamp = async () => (await get("scan-stamps"))["scene.ply"];
  assert.equal(await stamp(), `5-${statSync(file).mtimeMs}`);
  writeFileSync(file, "second");
  assert.equal(await stamp(), `6-${statSync(file).mtimeMs}`);
  unlinkSync(file);
  assert.equal(await stamp(), undefined);
});

const cleanupTempProject = (dir: string): void => {
  try {
    removeTempProject(dir);
  } catch (err) {
    console.warn(`warning: failed to remove temp project ${dir}: ${err instanceof Error ? err.message : String(err)}`);
  }
};

const killChildSafe = async (child: ChildProcess | null | undefined): Promise<void> => {
  if (!child) return;
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    child.kill();
  } catch {
    return;
  }
  await new Promise<void>((res) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      res();
      return;
    }
    const onDone = (): void => {
      clearTimeout(hardTimer);
      clearTimeout(giveUpTimer);
      res();
    };
    const hardTimer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
    }, 2_000);
    const giveUpTimer = setTimeout(() => {
      child.off("close", onDone);
      child.off("exit", onDone);
      res();
    }, 5_000);
    hardTimer.unref();
    giveUpTimer.unref();
    child.once("close", onDone);
    child.once("exit", onDone);
  });
};

const countThreeCopies = (bundleText: string): number =>
  (bundleText.match(/\bREVISION\s*=\s*"\d+"/g) ?? []).length;

const assertEngineBundle = (bundleText: string, kind: "radix" | "spark", expectedThreeRevision?: string): void => {
  assert.equal(countThreeCopies(bundleText), 1, "expected exactly one copy of three in page bundle");
  if (expectedThreeRevision) {
    assert.equal(
      bundleText.split(`REVISION = "${expectedThreeRevision}"`).length - 1,
      1,
      `expected three REVISION "${expectedThreeRevision}"`,
    );
  }
  if (kind === "spark") {
    assert.equal(bundleText.split("class SparkRenderer").length - 1, 1);
    assert.equal(bundleText.includes("class SplatRenderer"), false);
  } else {
    assert.equal(bundleText.includes("SplatRenderer"), true);
    assert.equal(bundleText.includes("class SparkRenderer"), false);
  }
};

test("the server serves a screen's manifest and numbered frames from public/screens/<name>/, and nothing else below public/", TEST_TIMEOUT, async (t) => {
  const p = tempProject(TEST_PROJECT, { name: "screens space" });
  let s: Awaited<ReturnType<typeof startServer>> | undefined;
  t.after(async () => {
    await s?.close();
    cleanupTempProject(p);
  });
  rmSync(join(p, "public"), { recursive: true });
  mkdirSync(join(p, "public", "screens", "tv"), { recursive: true });
  copyFileSync(join(TEST_PROJECT, "public", "scene.ply"), join(p, "public", "scene.ply"));
  writeFileSync(join(p, "public", "screens", "tv", "manifest.json"), '{"fps":30}');
  writeFileSync(join(p, "public", "screens", "tv", "00007.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  writeFileSync(join(p, "public", "screens", "tv", "notes.txt"), "private");
  s = await startServer({ projectDir: p, res: "preview", open: false });
  const screenFile = (rel: string) => fetch(s!.url + "/scan/" + encodeURIComponent(rel));
  assert.equal(await (await screenFile("screens/tv/manifest.json")).text(), '{"fps":30}');
  const frame = await screenFile("screens/tv/00007.jpg");
  assert.equal(frame.status, 200);
  assert.equal(frame.headers.get("content-type"), "image/jpeg");
  for (const bad of ["screens/tv/notes.txt", "screens/tv/../../package.json", "screens/../package.json", "screens/tv/sub/00001.jpg",
    "screens/tv/7.jpg", "screens/t v/00007.jpg", "src/blocking.ts"]) {
    assert.equal((await screenFile(bad)).status, 404, bad);
  }
  assert.equal((await fetch(s.url + "/scan/screens/tv/00007.jpg")).status, 404, "only as one encoded segment");
  assert.ok(!existsSync(join(TEST_PROJECT, "public", "screens")), "the fixture is untouched");
});

test(
  "the server serves the film, the bundle, the scan and notes, on localhost only",
  TEST_TIMEOUT,
  async (t) => {
    const p = tempProject(TEST_PROJECT, { name: "srv space" });
    let s: Awaited<ReturnType<typeof startServer>> | undefined;
    t.after(async () => {
      await s?.close();
      cleanupTempProject(p);
    });
    s = await startServer({ projectDir: p, res: "preview", open: false });

    assert.match(s.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    const htmlRes = await fetch(s.url + "/app");
    assert.equal(htmlRes.status, 200);
    // No other site may frame the window: the page, the API and error responses all say so.
    for (const r of [htmlRes, await fetch(s.url + "/api/film"), await fetch(s.url + "/no-such-path")]) {
      assert.equal(r.headers.get("content-security-policy"), "frame-ancestors 'self'");
      assert.equal(r.headers.get("x-frame-options"), "SAMEORIGIN");
    }
    const html = await htmlRes.text();
    assert.match(html, /window\.__REVIEW__\s*=\s*\{/);

    const film = (await (await fetch(s.url + "/api/film")).json()) as {
      format: string;
      engineKey: string;
      track: { shape?: string; size?: [number, number] };
    };
    assert.equal(film.format, "splat-walkthrough-film");
    const shape = film.track.shape ?? "16:9";
    const master = film.track.size ?? [1920, 1080];
    // `preview` is 640 x 360 on a 16:9 Spark project and an alias of 720p on a Radix one.
    if (shape === "16:9") {
      const previewSize = reviewEngineKind(p) === "radix" ? "[1280,720]" : "[640,360]";
      assert.ok(html.includes(`"size":${previewSize}`), `expected size ${previewSize}`);
    }
    assert.ok(
      html.includes(`"shape":${JSON.stringify(shape)},"master":${JSON.stringify(master)}`),
      `expected shape ${shape} and master ${JSON.stringify(master)} in window.__REVIEW__`,
    );

    const st = (await (await fetch(s.url + "/api/state")).json()) as {
      bundleHash: string;
      engineKey: string;
      error: string | null;
    };
    assert.match(st.bundleHash, /^[0-9a-f]{64}$/);
    assert.equal(st.engineKey, film.engineKey);
    assert.equal(st.error, null);
    const pageJs = await fetch(s.url + "/page.js");
    assert.equal(pageJs.headers.get("content-type"), "text/javascript; charset=utf-8");
    assert.equal(pageJs.headers.get("x-content-type-options"), "nosniff");
    const pageCss = await fetch(s.url + "/page.css");
    assert.equal(pageCss.headers.get("content-type"), "text/css; charset=utf-8");
    assert.equal(pageCss.headers.get("x-content-type-options"), "nosniff");
    const head = await fetch(s.url + "/scan/scene.ply", { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("x-content-type-options"), "nosniff");
    const plyBytes = statSync(join(p, "public", "scene.ply")).size;
    assert.equal(plyBytes > 0, true);
    assert.equal(Number(head.headers.get("content-length")), plyBytes);
    assert.equal((await fetch(s.url + "/scan/..%2Fpackage.json")).status, 404);
    assert.equal((await fetch(s.url + "/scan/sub/scene.ply")).status, 404);
    assert.equal((await fetch(s.url + "/scan/missing.ply")).status, 404);
    assert.equal((await fetch(s.url + "/src/blocking.ts")).status, 404);

    const thumbBytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    const made = (await (
      await fetch(s.url + "/api/notes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ note: SAMPLE_NOTE, thumb: thumbBytes.toString("base64") }),
      })
    ).json()) as { id: number; status: string; thumb: string | null };
    assert.equal(made.id, 1);
    assert.equal(made.thumb, "review/thumbs/1.jpg");
    const list = (await (await fetch(s.url + "/api/notes")).json()) as { notes: { id: number }[] };
    assert.equal(list.notes.length, 1);

    const thumbRes = await fetch(s.url + "/thumbs/1.jpg");
    assert.equal(thumbRes.status, 200);
    assert.equal(thumbRes.headers.get("content-type"), "image/jpeg");
    assert.equal(thumbRes.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(Buffer.from(await thumbRes.arrayBuffer()), thumbBytes);

    const patched = (await (
      await fetch(s.url + "/api/notes/1", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: "done", reply: "fixed" }),
      })
    ).json()) as { status: string; reply: string | null };
    assert.equal(patched.status, "done");
    assert.equal(patched.reply, "fixed");

    const delRes = await fetch(s.url + "/api/notes/1", { method: "DELETE" });
    assert.equal(delRes.ok, true);
    const afterDel = (await (await fetch(s.url + "/api/notes")).json()) as { notes: unknown[] };
    assert.equal(afterDel.notes.length, 0);
    assert.equal((await fetch(s.url + "/thumbs/1.jpg")).status, 404);
  },
);

test("the bundle holds one three and one Spark", TEST_TIMEOUT, async (t) => {
  const b = await createPageBuild(SPARK_FIXTURE);
  t.after(async () => {
    await b.dispose();
  });
  const { js, hash } = await b.rebuild();
  assert.match(hash, /^[0-9a-f]{64}$/);
  assertEngineBundle(Buffer.from(js).toString("utf8"), "spark", REVIEW_THREE_REVISION);
});

test("the bundle holds one three and the project's engine", TEST_TIMEOUT, async (t) => {
  const b = await createPageBuild(TEST_PROJECT);
  t.after(async () => {
    await b.dispose();
  });
  const { js, hash } = await b.rebuild();
  assert.match(hash, /^[0-9a-f]{64}$/);
  assertEngineBundle(Buffer.from(js).toString("utf8"), reviewEngineKind(TEST_PROJECT));
});

test(
  "the bundle builds an older project without gfxItems.ts or gfx.ts and without project node_modules",
  TEST_TIMEOUT,
  async (t) => {
    for (const donor of [SPARK_FIXTURE, TEST_PROJECT]) {
      const p = tempProject(donor, {
        name: "older space",
        drop: ["src/gfxItems.ts", "src/gfx.ts"],
      });
      let b: Awaited<ReturnType<typeof createPageBuild>> | undefined;
      t.after(async () => {
        await b?.dispose();
        cleanupTempProject(p);
      });
      removeProjectNodeModules(p);
      assert.equal(existsSync(join(p, "node_modules")), false);
      b = await createPageBuild(p);
      const { js } = await b.rebuild();
      assertEngineBundle(Buffer.from(js).toString("utf8"), reviewEngineKind(p), REVIEW_THREE_REVISION);
      await b.dispose();
      b = undefined;
      cleanupTempProject(p);
    }
  },
);

test("scan route serves exact ranges, whole files and unsatisfiable ranges", TEST_TIMEOUT, async (t) => {
  const p = tempProject(TEST_PROJECT, { name: "scan range" });
  let s: Awaited<ReturnType<typeof startServer>> | undefined;
  t.after(async () => {
    await s?.close();
    cleanupTempProject(p);
  });
  s = await startServer({ projectDir: p, res: "preview", open: false });
  const url = s.url + "/scan/scene.ply";
  const bytes = readFileSync(join(p, "public", "scene.ply"));
  const partial = await fetch(url, { headers: { Range: "bytes=17-48" }, signal: t.signal });
  const body = Buffer.from(await partial.arrayBuffer());
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get("content-range"), `bytes 17-48/${bytes.length}`);
  assert.deepEqual(body, bytes.subarray(17, 49));
  const whole = await fetch(url, { signal: t.signal });
  assert.deepEqual(Buffer.from(await whole.arrayBuffer()), bytes);
  assert.equal(whole.status, 200);
  const invalid = await fetch(url, { headers: { Range: `bytes=${bytes.length}-` }, signal: t.signal });
  await invalid.body?.cancel();
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get("content-range"), `bytes */${bytes.length}`);
});

test("media route honors Range requests", TEST_TIMEOUT, async (t) => {
  const p = tempProject(TEST_PROJECT, { name: "range space" });
  let s: Awaited<ReturnType<typeof startServer>> | undefined;
  t.after(async () => {
    await s?.close();
    cleanupTempProject(p);
  });
  s = await startServer({ projectDir: p, res: "preview", open: false });
  const partial = await fetch(s.url + "/media/scene.ply", {
    headers: { Range: "bytes=0-31" },
  });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get("accept-ranges"), "bytes");
  assert.equal(partial.headers.get("x-content-type-options"), "nosniff");
  assert.match(partial.headers.get("content-range") ?? "", /^bytes 0-31\/\d+$/);
  const buf = new Uint8Array(await partial.arrayBuffer());
  assert.equal(buf.byteLength, 32);
  assert.equal((await fetch(s.url + "/media/..%2Fpackage.json")).status, 404);
});

test("review.mts default command prints URL and stays up until killed", TEST_TIMEOUT, async (t) => {
  const p = tempProject(TEST_PROJECT, { name: "cli space" });
  let child: ChildProcess | undefined;
  t.after(async () => {
    await killChildSafe(child);
    cleanupTempProject(p);
  });
  assert.equal(existsSync(join(p, "src", "motion.ts")), true);
  child = spawn(process.execPath, [REVIEW_CLI, p, "--no-open", "--port", "0"], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  const url = await new Promise<string>((res, rej) => {
    let out = "";
    let err = "";
    const timer = setTimeout(() => rej(new Error(`timed out waiting for URL\nstdout: ${out}\nstderr: ${err}`)), 15_000);
    child!.stdout!.on("data", (chunk) => {
      out += String(chunk);
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (m) {
        clearTimeout(timer);
        res(m[0]);
      }
    });
    child!.stderr!.on("data", (chunk) => {
      err += String(chunk);
    });
    child!.on("exit", (code) => {
      clearTimeout(timer);
      rej(new Error(`review.mts exited early with code ${code}\nstdout: ${out}\nstderr: ${err}`));
    });
  });

  const stRes = await fetch(url + "/api/state");
  assert.equal(stRes.status, 200);
  const st = (await stRes.json()) as { bundleHash: string; error: string | null };
  assert.match(st.bundleHash, /^[0-9a-f]{64}$/);
  assert.equal(st.error, null);
});

test(
  "the bundle falls back to review's three and Spark when the project has no node_modules",
  TEST_TIMEOUT,
  async (t) => {
    for (const donor of [SPARK_FIXTURE, TEST_PROJECT]) {
      const p = tempProject(donor, { name: "no nm space" });
      let b: Awaited<ReturnType<typeof createPageBuild>> | undefined;
      t.after(async () => {
        await b?.dispose();
        cleanupTempProject(p);
      });
      removeProjectNodeModules(p);
      assert.equal(existsSync(join(p, "node_modules")), false);
      b = await createPageBuild(p);
      const { js } = await b.rebuild();
      assertEngineBundle(Buffer.from(js).toString("utf8"), reviewEngineKind(p), REVIEW_THREE_REVISION);
      await b.dispose();
      b = undefined;
      cleanupTempProject(p);
    }
  },
);

const rawHttpRequest = (
  port: number,
  opts: { method: string; path: string; headers?: Record<string, string>; body?: string },
): Promise<{ status: number; body: string }> =>
  new Promise((res, rej) => {
    const req = httpRequest(
      {
        hostname: "127.0.0.1",
        port,
        method: opts.method,
        path: opts.path,
        headers: opts.headers,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (c: Buffer) => chunks.push(c));
        response.on("end", () => {
          res({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", rej);
    if (opts.body !== undefined) {
      req.write(opts.body);
    }
    req.end();
  });

test(
  "server rejects foreign Host, foreign Origin, and non-JSON content types",
  TEST_TIMEOUT,
  async (t) => {
    const p = tempProject(TEST_PROJECT, { name: "origin check" });
    let s: Awaited<ReturnType<typeof startServer>> | undefined;
    t.after(async () => {
      await s?.close();
      cleanupTempProject(p);
    });
    s = await startServer({ projectDir: p, res: "preview", open: false });
    const port = Number(new URL(s.url).port);

    const evilHost = await rawHttpRequest(port, {
      method: "GET",
      path: "/api/state",
      headers: { Host: "evil.example" },
    });
    assert.equal(evilHost.status, 403);

    const localhostOk = await rawHttpRequest(port, {
      method: "GET",
      path: "/api/state",
      headers: { Host: `localhost:${port}` },
    });
    assert.equal(localhostOk.status, 200);

    const evilOrigin = await fetch(s.url + "/api/notes", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://evil.example",
      },
      body: JSON.stringify({ note: SAMPLE_NOTE }),
    });
    assert.equal(evilOrigin.status, 403);

    const badCt = await fetch(s.url + "/api/notes", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ note: SAMPLE_NOTE }),
    });
    assert.equal(badCt.status, 415);

    const notesAfter = (await (await fetch(s.url + "/api/notes")).json()) as { notes: unknown[] };
    assert.equal(notesAfter.notes.length, 0);

    const ownOrigin = await fetch(s.url + "/api/notes", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: s.url,
      },
      body: JSON.stringify({ note: SAMPLE_NOTE }),
    });
    assert.equal(ownOrigin.status, 201);

    const evilDelete = await fetch(s.url + "/api/notes/1", {
      method: "DELETE",
      headers: { origin: "http://evil.example" },
    });
    assert.equal(evilDelete.status, 403);

    const badPatchCt = await fetch(s.url + "/api/notes/1", {
      method: "PATCH",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ status: "done" }),
    });
    assert.equal(badPatchCt.status, 415);

    // Another site's no-cors GET carries no Origin but does carry Sec-Fetch-Site: refused on /api/*. The page's own
    // requests (same-origin), a typed address ("none") and Node clients (no such header) pass.
    for (const [site, status] of [["cross-site", 403], ["same-site", 403], ["same-origin", 200], ["none", 200], [undefined, 200]] as const) {
      const r = await rawHttpRequest(port, {
        method: "GET",
        path: "/api/state",
        headers: { Host: `127.0.0.1:${port}`, ...(site ? { "Sec-Fetch-Site": site } : {}) },
      });
      assert.equal(r.status, status, `Sec-Fetch-Site ${site}`);
    }
    // Every method but GET and HEAD checks Origin, not just POST, PATCH and DELETE
    const evilPut = await fetch(s.url + "/api/v1/hello", { method: "PUT", headers: { origin: "http://evil.example" } });
    assert.equal(evilPut.status, 403);
  },
);

test(
  "server validates POST and PATCH note bodies and enforces body size limits",
  TEST_TIMEOUT,
  async (t) => {
    const p = tempProject(TEST_PROJECT, { name: "note check" });
    let s: Awaited<ReturnType<typeof startServer>> | undefined;
    t.after(async () => {
      await s?.close();
      cleanupTempProject(p);
    });
    s = await startServer({ projectDir: p, res: "preview", open: false });

    const noActive = { ...SAMPLE_NOTE } as Record<string, unknown>;
    delete noActive.active;
    const r1 = await fetch(s.url + "/api/notes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ note: noActive }),
    });
    assert.equal(r1.status, 400);
    const e1 = (await r1.json()) as { error: string };
    assert.equal(e1.error.includes("\n"), false);
    assert.match(e1.error, /active/);

    const notJpeg = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64");
    const r2 = await fetch(s.url + "/api/notes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ note: SAMPLE_NOTE, thumb: notJpeg }),
    });
    assert.equal(r2.status, 400);
    const e2 = (await r2.json()) as { error: string };
    assert.equal(e2.error.includes("\n"), false);
    assert.match(e2.error, /JPEG/i);

    const notesEmpty = (await (await fetch(s.url + "/api/notes")).json()) as { notes: unknown[] };
    assert.equal(notesEmpty.notes.length, 0);

    const created = await fetch(s.url + "/api/notes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ note: SAMPLE_NOTE }),
    });
    assert.equal(created.status, 201);

    const badStatus = await fetch(s.url + "/api/notes/1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "x" }),
    });
    assert.equal(badStatus.status, 400);
    const e3 = (await badStatus.json()) as { error: string };
    assert.equal(e3.error.includes("\n"), false);
    assert.match(e3.error, /status/);

    const extraField = await fetch(s.url + "/api/notes/1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: 99 }),
    });
    assert.equal(extraField.status, 400);

    const bigPatch = await fetch(s.url + "/api/notes/1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reply: "a".repeat(70 * 1024) }),
    });
    assert.equal(bigPatch.status, 413);

    const bigPost = await fetch(s.url + "/api/notes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ note: SAMPLE_NOTE, thumb: "A".repeat(4 * 1024 * 1024 + 100) }),
    });
    assert.equal(bigPost.status, 413);
  },
);

test(
  "a bundle that fails to build still serves GET /app with the error in words and sets /api/state error",
  TEST_TIMEOUT,
  async (t) => {
    const p = tempProject(TEST_PROJECT, { name: "bad bundle" });
    let s: Awaited<ReturnType<typeof startServer>> | undefined;
    t.after(async () => {
      await s?.close();
      cleanupTempProject(p);
    });
    const phonePath = join(p, "src", "phone.ts");
    writeFileSync(phonePath, `${readFileSync(phonePath, "utf8")}\nexport const BROKEN = ;\n`, "utf8");
    s = await startServer({ projectDir: p, res: "preview", open: false });

    const pageRes = await fetch(s.url + "/app");
    assert.equal(pageRes.status, 200);
    const html = await pageRes.text();
    assert.match(html, /id="error-banner" class="error-banner">/);
    assert.match(html, /scan-drop/);
    assert.match(html, /phone\.ts/);

    const st = (await (await fetch(s.url + "/api/state")).json()) as {
      bundleHash: string;
      error: string | null;
    };
    assert.equal(st.bundleHash, "");
    assert.equal(typeof st.error, "string");
    assert.equal(st.error!.includes("\n"), false);
    assert.match(st.error!, /phone\.ts/);
  },
);

test(
  "review.mts exits 1 with a plain message when the port is already in use",
  TEST_TIMEOUT,
  async (t) => {
    const p = tempProject(TEST_PROJECT, { name: "port busy" });
    const blocker = createHttpServer((_req, res) => {
      res.end("busy");
    });
    t.after(async () => {
      if (blocker.listening) {
        await new Promise<void>((res) => blocker.close(() => res()));
      }
      cleanupTempProject(p);
    });
    await new Promise<void>((res) => blocker.listen(0, "127.0.0.1", () => res()));
    const port = (blocker.address() as AddressInfo).port;
    const res = spawnSync(process.execPath, [REVIEW_CLI, p, "--no-open", "--port", String(port)], {
      encoding: "utf8",
      timeout: 15_000,
    });
    assert.equal(res.status, 1);
    assert.equal(res.stderr.trim(), `port ${port} is in use: pass --port with another number`);
  },
);

type SseStream = {
  next: (predicate: (ev: Record<string, unknown>) => boolean, timeoutMs?: number) => Promise<Record<string, unknown>>;
  close: () => void;
};

const connectSse = (url: string, connectTimeoutMs = 10_000): Promise<SseStream> =>
  new Promise((resolveStream, rejectStream) => {
    const parsed = new URL(url);
    const connectTimer = setTimeout(() => {
      req.destroy();
      rejectStream(new Error("timed out connecting to SSE"));
    }, connectTimeoutMs);
    const req = httpRequest(
      {
        hostname: parsed.hostname,
        port: Number(parsed.port),
        path: parsed.pathname + parsed.search,
        method: "GET",
      },
      (res) => {
        clearTimeout(connectTimer);
        if (res.statusCode !== 200) {
          res.resume();
          rejectStream(new Error(`SSE failed with status ${res.statusCode}`));
          return;
        }
        const events: Record<string, unknown>[] = [];
        const waiters: Array<{
          predicate: (ev: Record<string, unknown>) => boolean;
          resolve: (ev: Record<string, unknown>) => void;
        }> = [];
        let buf = "";

        const deliver = (ev: Record<string, unknown>): void => {
          const idx = waiters.findIndex((w) => w.predicate(ev));
          if (idx >= 0) {
            const [w] = waiters.splice(idx, 1);
            w.resolve(ev);
          } else {
            events.push(ev);
          }
        };

        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          buf += chunk;
          let split = buf.indexOf("\n\n");
          while (split >= 0) {
            const block = buf.slice(0, split);
            buf = buf.slice(split + 2);
            for (const line of block.split(/\r?\n/)) {
              if (line.startsWith("data:")) {
                try {
                  deliver(JSON.parse(line.slice(5).trim()) as Record<string, unknown>);
                } catch {
                  // ignore malformed lines
                }
              }
            }
            split = buf.indexOf("\n\n");
          }
        });

        resolveStream({
          next: (predicate, timeoutMs = 15_000) => {
            const existingIdx = events.findIndex(predicate);
            if (existingIdx >= 0) {
              return Promise.resolve(events.splice(existingIdx, 1)[0]);
            }
            return new Promise((resEv, rejEv) => {
              const entry = {
                predicate,
                resolve: (ev: Record<string, unknown>) => {
                  clearTimeout(timer);
                  resEv(ev);
                },
              };
              const timer = setTimeout(() => {
                const i = waiters.indexOf(entry);
                if (i >= 0) waiters.splice(i, 1);
                rejEv(new Error("timed out waiting for SSE event"));
              }, timeoutMs);
              waiters.push(entry);
            });
          },
          close: () => {
            req.destroy();
            res.destroy();
          },
        });
      },
    );
    req.on("error", (err) => {
      clearTimeout(connectTimer);
      rejectStream(err);
    });
    req.end();
  });

test(
  "POST /api/background updates only the BACKGROUND line in src/blocking.ts and emits a film event with the same engineKey",
  TEST_TIMEOUT,
  async (t) => {
    const sourceProject = TEST_BG ?? TEST_PROJECT;
    const p = tempProject(sourceProject, { name: "bg save" });
    let s: Awaited<ReturnType<typeof startServer>> | undefined;
    let sse: SseStream | undefined;
    t.after(async () => {
      sse?.close();
      await s?.close();
      cleanupTempProject(p);
    });

    const blockingPath = join(p, "src", "blocking.ts");
    if (!TEST_BG) {
      const orig = readFileSync(blockingPath, "utf8");
      if (!/^export\s+const\s+BACKGROUND\b/m.test(orig)) {
        writeFileSync(blockingPath, `${orig}\r\nexport const BACKGROUND = { color: [1, 0, 1] };\r\n`, "utf8");
      } else if (orig.includes("[0.2, 0.4, 0.6]")) {
        const reset = stripBackgroundExport(orig);
        writeFileSync(blockingPath, `${reset}\r\nexport const BACKGROUND = { color: [1, 0, 1] };\r\n`, "utf8");
      }
    }
    s = await startServer({ projectDir: p, res: "preview", open: false });
    sse = await connectSse(s.url + "/api/events");

    const filmBefore = (await (await fetch(s.url + "/api/film")).json()) as {
      engineKey: string;
      background: unknown;
    };
    const beforeBytes = readFileSync(blockingPath);
    const beforeText = beforeBytes.toString("utf8");
    const lineMatch = /^export const BACKGROUND\b[^;]*;/m.exec(beforeText);
    assert.ok(lineMatch, "expected a single BACKGROUND statement in test blocking.ts");
    const prefixBytes = Buffer.from(beforeText.slice(0, lineMatch.index), "utf8");
    const suffixBytes = Buffer.from(beforeText.slice(lineMatch.index + lineMatch[0].length), "utf8");
    assert.equal(
      Buffer.concat([prefixBytes, Buffer.from(lineMatch[0], "utf8"), suffixBytes]).equals(beforeBytes),
      true,
    );

    const badOrigin = await fetch(s.url + "/api/background", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://evil.example" },
      body: JSON.stringify({ background: { color: [0.2, 0.4, 0.6] } }),
    });
    assert.equal(badOrigin.status, 403);

    const badCt = await fetch(s.url + "/api/background", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ background: { color: [0.2, 0.4, 0.6] } }),
    });
    assert.equal(badCt.status, 415);

    const badRange = await fetch(s.url + "/api/background", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ background: { color: [1.5, 0, 0] } }),
    });
    assert.equal(badRange.status, 400);
    const badRangeBody = (await badRange.json()) as { error: string };
    assert.equal(badRangeBody.error.includes("\n"), false);

    const posted = { color: [0.2, 0.4, 0.6] as [number, number, number] };
    const expectedColorStmt = "export const BACKGROUND: Background | null = { color: [0.2, 0.4, 0.6] };";
    const expectedColorBytes = Buffer.concat([
      prefixBytes,
      Buffer.from(expectedColorStmt, "utf8"),
      suffixBytes,
    ]);
    const filmEventPromise = sse.next((ev) => ev.type === "film");
    const postRes = await fetch(s.url + "/api/background", {
      method: "POST",
      headers: { "content-type": "application/json", origin: s.url },
      body: JSON.stringify({ background: posted }),
    });
    assert.equal(postRes.status, 200);
    assert.deepEqual(await postRes.json(), { ok: true });

    assert.equal(readFileSync(blockingPath).equals(expectedColorBytes), true);

    const ev = await filmEventPromise;
    assert.equal(ev.engineKey, filmBefore.engineKey);

    const filmAfter = (await (await fetch(s.url + "/api/film")).json()) as {
      engineKey: string;
      background: unknown;
    };
    assert.equal(filmAfter.engineKey, filmBefore.engineKey);
    assert.deepEqual(filmAfter.background, posted);

    const postedSky = {
      sky: {
        top: [0.25, 0.45, 0.9] as [number, number, number],
        low: [0.8, 0.86, 0.95] as [number, number, number],
      },
    };
    const expectedSkyStmt =
      "export const BACKGROUND: Background | null = { sky: { top: [0.25, 0.45, 0.9], low: [0.8, 0.86, 0.95] } };";
    const expectedSkyBytes = Buffer.concat([
      prefixBytes,
      Buffer.from(expectedSkyStmt, "utf8"),
      suffixBytes,
    ]);
    const skyEventPromise = sse.next((ev) => ev.type === "film");
    const skyRes = await fetch(s.url + "/api/background", {
      method: "POST",
      headers: { "content-type": "application/json", origin: s.url },
      body: JSON.stringify({ background: postedSky }),
    });
    assert.equal(skyRes.status, 200);
    assert.deepEqual(await skyRes.json(), { ok: true });
    assert.equal(readFileSync(blockingPath).equals(expectedSkyBytes), true);
    const skyEv = await skyEventPromise;
    assert.equal(skyEv.engineKey, filmBefore.engineKey);
    const filmSky = (await (await fetch(s.url + "/api/film")).json()) as {
      engineKey: string;
      background: unknown;
    };
    assert.equal(filmSky.engineKey, filmBefore.engineKey);
    assert.deepEqual(filmSky.background, postedSky);
  },
);

const NIGHT_SKY_EFFECT_ARRAY =
  '[{ kind: "night", at: 1, fall: 1, sky: { day: [[0.2, 0.4, 0.9], [0.8, 0.85, 0.95]], night: [[0.01, 0.02, 0.05], [0.03, 0.04, 0.08]] } }]';

test(
  "POST /api/background returns 409 and leaves src/blocking.ts untouched when there is no BACKGROUND line or when night has a sky",
  TEST_TIMEOUT,
  async (t) => {
    const dirs: string[] = [];
    const servers: Array<Awaited<ReturnType<typeof startServer>>> = [];
    t.after(async () => {
      for (const srv of servers) await srv.close();
      for (const d of dirs) cleanupTempProject(d);
    });

    // 1. No BACKGROUND line -> 409
    const p = tempProject(TEST_PROJECT, { name: "bg no line" });
    dirs.push(p);
    const blockingPath = join(p, "src", "blocking.ts");
    const noBgText = stripBackgroundExport(readFileSync(blockingPath, "utf8"));
    writeFileSync(blockingPath, noBgText, "utf8");
    const beforeBytes = readFileSync(blockingPath);
    const s = await startServer({ projectDir: p, res: "preview", open: false });
    servers.push(s);
    {
      const res = await fetch(s.url + "/api/background", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ background: { color: [1, 0, 1] } }),
      });
      assert.equal(res.status, 409);
      const body = (await res.json()) as { error: string };
      assert.match(body.error, /made before backgrounds/);
      assert.equal(body.error.includes("\n"), false);
      assert.equal(readFileSync(blockingPath).equals(beforeBytes), true);
    }
    await s.close();

    // 2. Night effect with a sky -> 409 for non-null, 200 for null
    const pNight = tempProject(TEST_PROJECT, { name: "bg night sky" });
    dirs.push(pNight);
    const nightBlocking = join(pNight, "src", "blocking.ts");
    const origNight = stripBackgroundExport(readFileSync(nightBlocking, "utf8"));
    const withNightSky = `${replaceEffectsExport(origNight, NIGHT_SKY_EFFECT_ARRAY)}\r\nexport const BACKGROUND = null;\r\n`;
    writeFileSync(nightBlocking, withNightSky, "utf8");
    const nightBeforeBytes = readFileSync(nightBlocking);
    const sNight = await startServer({ projectDir: pNight, res: "preview", open: false });
    servers.push(sNight);
    {
      const res = await fetch(sNight.url + "/api/background", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ background: { color: [0.1, 0.2, 0.3] } }),
      });
      assert.equal(res.status, 409);
      const body = (await res.json()) as { error: string };
      assert.equal(body.error, "this film's night effect has a sky of its own");
      assert.equal(readFileSync(nightBlocking).equals(nightBeforeBytes), true);

      // Setting null (no background) is always allowed even when night has a sky.
      const nullRes = await fetch(sNight.url + "/api/background", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ background: null }),
      });
      assert.equal(nullRes.status, 200);
      assert.deepEqual(await nullRes.json(), { ok: true });
    }
    await sNight.close();

    // 3. No-semicolon BACKGROUND line, invalid UTF-8, and live night sky on disk -> 409 and file untouched.
    const pUnsafe = tempProject(TEST_PROJECT, { name: "bg unsafe" });
    dirs.push(pUnsafe);
    const unsafeBlocking = join(pUnsafe, "src", "blocking.ts");
    const origUnsafe = stripBackgroundExport(readFileSync(unsafeBlocking, "utf8"));
    const nextExportMatch = /^export const (?:TURN_PEAK_DEG|LENS_HFOV)\b/m.exec(origUnsafe);
    assert.ok(nextExportMatch, "expected TURN_PEAK_DEG or LENS_HFOV export in blocking.ts");
    const noSemiText =
      origUnsafe.slice(0, nextExportMatch.index) +
      "export const BACKGROUND = null\r\n" +
      origUnsafe.slice(nextExportMatch.index);
    writeFileSync(unsafeBlocking, noSemiText, "utf8");
    const noSemiBytes = readFileSync(unsafeBlocking);
    const sUnsafe = await startServer({ projectDir: pUnsafe, res: "preview", open: false });
    servers.push(sUnsafe);
    {
      const res = await fetch(sUnsafe.url + "/api/background", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ background: { color: [1, 0, 1] } }),
      });
      assert.equal(res.status, 409);
      const body = (await res.json()) as { error: string };
      assert.equal(body.error, "blocking.ts: the BACKGROUND line could not be changed safely; edit it by hand");
      assert.equal(readFileSync(unsafeBlocking).equals(noSemiBytes), true);

      // Non-UTF-8 bytes in blocking.ts must return 409 (one line) and leave the file untouched.
      const badUtf8Bytes = Buffer.concat([
        Buffer.from("// caf", "utf8"),
        Buffer.from([0xe9]),
        Buffer.from("\r\n", "utf8"),
        Buffer.from(origUnsafe, "utf8"),
        Buffer.from("\r\nexport const BACKGROUND = null;\r\n", "utf8"),
      ]);
      writeFileSync(unsafeBlocking, badUtf8Bytes);
      const utf8Res = await fetch(sUnsafe.url + "/api/background", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ background: { color: [1, 0, 1] } }),
      });
      assert.equal(utf8Res.status, 409);
      const utf8Body = (await utf8Res.json()) as { error: string };
      assert.equal(utf8Body.error.includes("\n"), false);
      assert.match(utf8Body.error, /UTF-8/);
      assert.equal(readFileSync(unsafeBlocking).equals(badUtf8Bytes), true);

      // A night sky written directly to disk (before the watcher exports) must still return 409 for a non-null save.
      const liveNightText = `${replaceEffectsExport(origUnsafe, NIGHT_SKY_EFFECT_ARRAY)}\r\nexport const BACKGROUND = null;\r\n`;
      writeFileSync(unsafeBlocking, liveNightText, "utf8");
      const liveNightBytes = readFileSync(unsafeBlocking);
      const liveRes = await fetch(sUnsafe.url + "/api/background", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ background: { color: [0.5, 0.5, 0.5] } }),
      });
      assert.equal(liveRes.status, 409);
      const liveBody = (await liveRes.json()) as { error: string };
      assert.equal(liveBody.error, "this film's night effect has a sky of its own");
      assert.equal(readFileSync(unsafeBlocking).equals(liveNightBytes), true);
    }
    await sUnsafe.close();
  },
);

for (const [kind, res, startSize, width] of [
  ["radix", "4k", "4K", 3840], ["radix", "preview", "720p", 1280],
  ["radix", undefined, "1080p", 1920], ["spark", "preview", "720p", 640],
  ["spark", undefined, "1080p", 1920],
] as const) {
  test(`window config and shape route for ${kind} at ${res ?? "default"}`, { timeout: 20_000 }, async (t) => {
    const root = mkdtempSync(join(tmpdir(), "review-shape-"));
    let server: Awaited<ReturnType<typeof startServer>> | undefined;
    t.after(async () => {
      await server?.close();
      cleanupTempProject(root);
    });
    mkdirSync(join(root, "src"));
    mkdirSync(join(root, "review/out"), { recursive: true });
    const blocking = join(root, "src/blocking.ts");
    const source = 'export const SHAPE = "16:9"; // keep this comment\n';
    writeFileSync(blocking, source);
    writeFileSync(join(root, "src/motion.ts"), "");
    writeFileSync(join(root, "src/phone.ts"), `export const ENGINE_KIND = "${kind}"; export const renderFrame = () => {};`);
    const exporter = join(root, "export.mts");
    writeFileSync(exporter, `import { SHAPE } from "./src/blocking.ts"; import { writeFileSync } from "node:fs";
      writeFileSync(new URL("./review/out/film.json", import.meta.url), JSON.stringify({ track: { shape: SHAPE }, engineKey: "test" }));`);
    server = await startServer({ projectDir: root, res, open: false,
      exportCommand: () => ({ command: process.execPath, args: [exporter] }) });
    const html = await (await fetch(server.url + "/app", { signal: AbortSignal.timeout(3000) })).text();
    const cfg = JSON.parse(/window\.__REVIEW__ = (\{[^;]+\});/.exec(html)![1]);
    assert.equal(html.includes('data-size="720p"'), kind === "radix");
    assert.equal(html.includes('data-shape="9:16"'), kind === "radix");
    assert.equal(cfg.engineKind, kind);
    assert.equal(cfg.projectShape, "16:9");
    assert.equal(cfg.startSize, startSize);
    assert.equal(cfg.size[0], width);
    if (kind === "spark" && res === undefined) {
      assert.equal(cfg.res, "1080p");
      assert.deepEqual(cfg.size, [1920, 1080]);
    }
    if (kind === "spark" && res === "preview") {
      assert.equal(cfg.res, "preview");
      assert.deepEqual(cfg.size, [640, 360]);
      const phone = join(root, "src/phone.ts");
      const config = async () => {
        const html = await (await fetch(server!.url + "/app", { signal: AbortSignal.timeout(3000) })).text();
        return JSON.parse(/window\.__REVIEW__ = (\{[^;]+\});/.exec(html)![1]);
      };
      writeFileSync(phone, 'export const ENGINE_KIND = "radix";');
      const radix = await config();
      assert.equal(radix.engineKind, "radix");
      assert.deepEqual(radix.size, [1280, 720]);
      writeFileSync(phone, 'export const ENGINE_KIND = "spark";');
      assert.deepEqual(await config(), cfg);
    }
    if (res === "4k") {
      const post = (shape: string) => fetch(server!.url + "/api/shape", { method: "POST",
        headers: { "content-type": "application/json" }, body: JSON.stringify({ shape }), signal: AbortSignal.timeout(8000) });
      for (const bad of ["3:2", "constructor"]) assert.equal((await post(bad)).status, 400);
      assert.equal(readFileSync(blocking, "utf8"), source);
      const saved = await post("9:16");
      assert.equal(saved.status, 200, saved.ok ? undefined : await saved.text());
      assert.equal((await saved.json()).track.shape, "9:16");
      const current = await fetch(server.url + "/api/film", { signal: AbortSignal.timeout(3000) });
      assert.equal((await current.json()).track.shape, "9:16");
      assert.equal(readFileSync(blocking, "utf8"), source.replace("16:9", "9:16"));
    }
  });
}

test("compare builds once on demand, refreshes, and preserves film bytes", TEST_TIMEOUT, async t => {
  const p = tempProject(TEST_PROJECT);
  let running: Awaited<ReturnType<typeof startServer>> | undefined;
  let builds = 0, disposed = false, changed = false;
  t.after(async () => {
    try { await running?.close(); } finally { removeTempProject(p); }
    assert.equal(disposed, true);
  });
  running = await startServer({ projectDir: p, open: false, compareBuild: {
    changed: () => changed,
    async rebuild() {
      builds++;
      changed = false;
      await new Promise<void>(resolve => setImmediate(resolve));
      if (builds === 3) throw Error("<script>bad</script>\nsecond line");
      return { hash: "compare", js: Buffer.from("compare" + builds), report: { arrow: false, holds: [] } };
    },
    async dispose() { disposed = true; },
  } });
  const get = (path: string) => fetch(running!.url + path, { signal: t.signal }).then(r => r.text());
  const before = await get("/api/film");
  assert.ok(JSON.parse(before).track);
  await get("/");
  assert.equal(builds, 0);
  assert.deepEqual(await Promise.all([get("/compare.js"), get("/compare.js")]), ["compare1", "compare1"]);
  assert.equal(builds, 1);
  changed = true;
  assert.equal(await get("/compare.js"), "compare2");
  changed = true;
  const failure = await get("/compare");
  assert.match(failure, /&lt;script&gt;bad/);
  assert.doesNotMatch(failure, /second line|<script>bad/);
  assert.equal(await get("/api/film"), before);
});

test("compare gives an older engine the sync command without breaking the window", TEST_TIMEOUT, async t => {
  const p = tempProject(TEST_PROJECT);
  let running: Awaited<ReturnType<typeof startServer>> | undefined;
  t.after(async () => { try { await running?.close(); } finally { removeTempProject(p); } });
  running = await startServer({ projectDir: p, open: false });
  const html = await (await fetch(running.url + "/compare", { signal: t.signal })).text();
  assert.match(html, /older engine.*python tools\/engine_sync\.py/i);
  assert.equal((await fetch(running.url + "/", { signal: t.signal })).status, 200);
});

test("compare command starts a server and the next command reuses it", { timeout: 45_000 }, async t => {
  const p = tempProject(TEST_PROJECT);
  const children: ChildProcess[] = [];
  t.after(async () => {
    try { for (const child of children.reverse()) await killChildSafe(child); }
    finally { removeTempProject(p); }
  });
  function command(reuse: boolean) {
    const child = spawn(process.execPath, [REVIEW_CLI, "compare", p, "--port", "0", "--no-open"],
      { stdio: ["ignore", "pipe", "pipe"] });
    children.push(child);
    return new Promise<string>((resolve, reject) => {
      let out = "", err = "";
      child.stdout.on("data", chunk => {
        out += chunk;
        if (!reuse && out.includes("/compare")) resolve(out.trim());
      });
      child.stderr.on("data", chunk => { err += chunk; });
      child.once("error", reject);
      child.once("exit", code => reuse && code === 0 ? resolve(out.trim()) : reject(Error(err)));
      t.signal.addEventListener("abort", () => reject(t.signal.reason), { once: true });
    });
  }
  const url = await command(false);
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/compare$/);
  assert.equal(await command(true), url);
});
