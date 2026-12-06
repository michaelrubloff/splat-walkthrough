import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { createPageBuild } from "../src/build.mts";
import { startServer } from "../src/server.mts";
import { SAMPLE_NOTE, TEST_PROJECT, removeTempProject, tempProject } from "./helpers.mts";

const REVIEW_CLI = resolve(import.meta.dirname, "..", "review.mts");
const skipMsg = TEST_PROJECT ? undefined : "set REVIEW_TEST_PROJECT to a project folder";

const cleanupTempProject = (dir: string): void => {
  try {
    removeTempProject(dir);
  } catch (err) {
    console.warn(`warning: failed to remove temp project ${dir}: ${err instanceof Error ? err.message : String(err)}`);
  }
};

test(
  "the server serves the film, the bundle, the scan and notes, on localhost only",
  { skip: skipMsg },
  async () => {
    const p = tempProject(TEST_PROJECT!, { name: "srv space" });
    const s = await startServer({ projectDir: p, res: "preview", open: false });
    try {
      assert.match(s.url, /^http:\/\/127\.0\.0\.1:\d+$/);
      const htmlRes = await fetch(s.url + "/");
      assert.equal(htmlRes.status, 200);
      const html = await htmlRes.text();
      assert.match(html, /window\.__REVIEW__\s*=\s*\{/);
      assert.match(html, /"size":\[640,360\]/);

      const film = (await (await fetch(s.url + "/api/film")).json()) as {
        format: string;
        engineKey: string;
      };
      assert.equal(film.format, "splat-walkthrough-film");
      const st = (await (await fetch(s.url + "/api/state")).json()) as {
        bundleHash: string;
        engineKey: string;
        error: string | null;
      };
      assert.match(st.bundleHash, /^[0-9a-f]{64}$/);
      assert.equal(st.engineKey, film.engineKey);
      assert.equal(st.error, null);
      assert.equal(
        (await fetch(s.url + "/page.js")).headers.get("content-type"),
        "text/javascript; charset=utf-8",
      );
      assert.equal(
        (await fetch(s.url + "/page.css")).headers.get("content-type"),
        "text/css; charset=utf-8",
      );
      const head = await fetch(s.url + "/scan/scene.ply", { method: "HEAD" });
      assert.equal(head.status, 200);
      assert.equal(Number(head.headers.get("content-length")) > 1e6, true);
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
    } finally {
      await s.close();
      cleanupTempProject(p);
    }
  },
);

test("the bundle holds one three and one Spark", { skip: skipMsg }, async () => {
  const b = await createPageBuild(TEST_PROJECT!);
  try {
    const { js, hash } = await b.rebuild();
    assert.match(hash, /^[0-9a-f]{64}$/);
    const text = Buffer.from(js).toString("utf8");
    assert.equal(text.split('REVISION = "180"').length - 1, 1);
    assert.equal(text.split("class SparkRenderer").length - 1, 1);
  } finally {
    await b.dispose();
  }
});

test(
  "the bundle builds an older project without gfxItems.ts or gfx.ts and without project node_modules",
  { skip: skipMsg },
  async () => {
    const p = tempProject(TEST_PROJECT!, { name: "older space", drop: ["src/gfxItems.ts", "src/gfx.ts"] });
    const b = await createPageBuild(p);
    try {
      const { js } = await b.rebuild();
      const text = Buffer.from(js).toString("utf8");
      assert.equal(text.split('REVISION = "180"').length - 1, 1);
      assert.equal(text.split("class SparkRenderer").length - 1, 1);
    } finally {
      await b.dispose();
      cleanupTempProject(p);
    }
  },
);

test("media route honors Range requests", { skip: skipMsg }, async () => {
  const p = tempProject(TEST_PROJECT!, { name: "range space" });
  const s = await startServer({ projectDir: p, res: "preview", open: false });
  try {
    const partial = await fetch(s.url + "/media/scene.ply", {
      headers: { Range: "bytes=0-31" },
    });
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get("accept-ranges"), "bytes");
    assert.match(partial.headers.get("content-range") ?? "", /^bytes 0-31\/\d+$/);
    const buf = new Uint8Array(await partial.arrayBuffer());
    assert.equal(buf.byteLength, 32);
    assert.equal((await fetch(s.url + "/media/..%2Fpackage.json")).status, 404);
  } finally {
    await s.close();
    cleanupTempProject(p);
  }
});

test("review.mts default command prints URL and stays up until killed", { skip: skipMsg }, async () => {
  const p = tempProject(TEST_PROJECT!, { name: "cli space" });
  try {
    assert.equal(existsSync(join(p, "src", "motion.ts")), true);
    const child = spawn(process.execPath, [REVIEW_CLI, p, "--no-open", "--port", "0"], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    try {
      const url = await new Promise<string>((res, rej) => {
        let out = "";
        let err = "";
        const timer = setTimeout(() => rej(new Error(`timed out waiting for URL\nstdout: ${out}\nstderr: ${err}`)), 15_000);
        child.stdout.on("data", (chunk) => {
          out += String(chunk);
          const m = out.match(/http:\/\/127\.0\.0\.1:\d+/);
          if (m) {
            clearTimeout(timer);
            res(m[0]);
          }
        });
        child.stderr.on("data", (chunk) => {
          err += String(chunk);
        });
        child.on("exit", (code) => {
          clearTimeout(timer);
          rej(new Error(`review.mts exited early with code ${code}\nstdout: ${out}\nstderr: ${err}`));
        });
      });

      const stRes = await fetch(url + "/api/state");
      assert.equal(stRes.status, 200);
      const st = (await stRes.json()) as { bundleHash: string; error: string | null };
      assert.match(st.bundleHash, /^[0-9a-f]{64}$/);
      assert.equal(st.error, null);
    } finally {
      child.kill();
      await new Promise<void>((res) => child.once("close", () => res()));
    }
  } finally {
    cleanupTempProject(p);
  }
});

test(
  "the bundle falls back to review's three and Spark when the project has no node_modules",
  { skip: skipMsg },
  async () => {
    const p = tempProject(TEST_PROJECT!, { name: "no nm space" });
    try {
      // Remove only the junction to node_modules on the temp copy
      unlinkSync(join(p, "node_modules"));
      assert.equal(existsSync(join(p, "node_modules")), false);
      const b = await createPageBuild(p);
      try {
        const { js } = await b.rebuild();
        const text = Buffer.from(js).toString("utf8");
        assert.equal(text.split('REVISION = "180"').length - 1, 1);
        assert.equal(text.split("class SparkRenderer").length - 1, 1);
      } finally {
        await b.dispose();
      }
    } finally {
      cleanupTempProject(p);
    }
  },
);
