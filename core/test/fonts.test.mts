import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { RADIX_FIXTURE, ensureTempNodeModules, removeTempProject } from "../../review/test/helpers.mts";

const root = resolve(import.meta.dirname, "../..");
const fonts = join(root, "core/src/fonts");
const { build } = createRequire(join(root, "review/package.json"))("esbuild") as typeof import("esbuild");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const sha = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const fileSha = (name: string) => sha(readFileSync(join(fonts, name)));

// A font service, or any font or stylesheet file on another host; and the package that fetches from the service.
const OUTSIDE = [
  /fonts\.(?:googleapis|gstatic)\.com|use\.typekit\.net|fonts\.bunny\.net|api\.fontshare\.com/i,
  /(?:https?:)?\/\/(?!127\.0\.0\.1|localhost)[\w.-]+\.[a-z]{2,}[^\s"'`)]*\.(?:woff2?|ttf|otf|eot|css)\b/i,
  /(?:from|import|require)\s*\(?\s*["']@remotion\/google-fonts/,
];
const outside = (text: string) => text.split("\n").filter((line) => OUTSIDE.some((re) => re.test(line)));

test("no source file loads a font or stylesheet from an outside host, but for the families a project adds", { timeout: 120_000 }, () => {
  // Only files git tracks: other tests running now keep temporary projects, with copies of these files, inside review/.
  const listed = spawnSync("git", ["-C", root, "ls-files", "-z", "--", "adapters", "core", "review"], { encoding: "utf8", timeout: 60_000 });
  assert.equal(listed.status, 0, `git ls-files: ${listed.error ?? listed.stderr}`);
  const found: string[] = [];
  let seen = 0;
  for (const path of listed.stdout.split("\0")) {
    // review/test/fixtures holds projects made with earlier versions, which keep their own font code
    if (!/\.(?:[cm]?[jt]sx?|css|html|py|json)$/.test(path) || /(?:^|\/)(?:vendor|fixtures)\/|(?:^|\/)package-lock\.json$/.test(path)) continue;
    if (!existsSync(join(root, path))) continue; // deleted, not yet committed
    seen++;
    for (const line of outside(read(path))) found.push(`${path}: ${line.trim()}`);
  }
  assert.ok(seen > 200, `only ${seen} files read`);
  // The one place: a family named in GFX.fonts that does not ship with the project (the next test shows when it runs).
  assert.equal(found.length, 1, found.join("\n"));
  assert.match(found[0], /^core\/src\/fonts\.ts: const css = `/);
});

test("the outside-host check catches the ways a page can ask for a font", { timeout: 10_000 }, () => {
  const host = "example.com";
  for (const line of [
    'import { loadFont } from "@remotion/' + 'google-fonts/Inter";',
    `@import url(https://${host}/a.css);`,
    `<link rel="stylesheet" href="//${host}/x/style.css?v=1">`,
    `new FontFace("A", "url(https://${host}/a.woff2)")`,
    "https://fonts." + "gstatic.com/s/a/v1/b",
  ]) assert.equal(outside(line).length, 1, line);
  for (const line of ['import "./style.css";', 'import a from "./fonts/a.woff2";', "http://127.0.0.1:80/page.css"]) {
    assert.equal(outside(line).length, 0, line);
  }
});

test("every bundled font matches its recorded size and hash and has its license beside it", { timeout: 10_000 }, () => {
  const notice = readFileSync(join(fonts, "NOTICE.md"), "utf8");
  const rows = [...notice.matchAll(/^\| `([\w.-]+\.woff2)` \| (Archivo|Source Sans 3)\b.*? \| (\d+) \| `([0-9a-f]{64})` \|$/gm)];
  const files = readdirSync(fonts).filter((name) => /\.(?:woff2?|ttf|otf)$/.test(name));
  assert.ok(files.length > 0);
  assert.deepEqual(rows.map((row) => row[1]).sort(), files.sort());
  const licenses: Record<string, [string, RegExp]> = {
    "Archivo": ["OFL-Archivo.txt", /^Copyright 2020 The Archivo Project Authors/],
    "Source Sans 3": ["OFL-SourceSans3.txt", /^Copyright 2010-2020 Adobe .* with Reserved Font Name 'Source'/],
  };
  for (const [, name, family, bytes, hash] of rows) {
    const data = readFileSync(join(fonts, name));
    assert.equal(data.subarray(0, 4).toString("latin1"), "wOF2", name);
    assert.equal(data.length, Number(bytes), name);
    assert.equal(sha(data), hash, name);
    assert.match(notice, new RegExp(`^- \`${name.replaceAll(".", "\\.")}\`: https://\\S+\\.woff2$`, "m"), `${name}: its source`);
    const [license, copyright] = licenses[family];
    const text = readFileSync(join(fonts, license), "utf8");
    assert.match(text, copyright);
    assert.match(text, /SIL OPEN FONT LICENSE Version 1\.1/);
    assert.match(text, /must be distributed entirely under this license/);
  }
});

type Face = { family: string; url: string; weight?: string; style?: string; unicodeRange?: string; status: string };
/** A page's font set, and a fetch that answers only for the font service's stylesheet and records every request.
 *  `ready` stands in for the time a font file takes to load. */
function page(t: TestContext, ready: () => Promise<void> = async () => {}) {
  const faces: Face[] = [], requests: string[] = [];
  const kept = Object.fromEntries(["document", "FontFace", "fetch"].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  t.after(() => {
    for (const [key, was] of Object.entries(kept)) {
      if (was) Object.defineProperty(globalThis, key, was);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  const set = (key: string, value: unknown) => Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  set("document", { fonts: { forEach: (f: (face: Face) => void) => faces.forEach(f), add: (face: Face) => faces.push(face) } });
  set("FontFace", class {
    status = "unloaded";
    family: string;
    url: string;
    constructor(family: string, source: string, descriptors: object) {
      this.family = family;
      this.url = /^url\((.*)\)$/.exec(source)![1];
      Object.assign(this, descriptors);
    }
    async load() { await ready(); this.status = "loaded"; return this; }
  });
  set("fetch", async (url: string) => {
    requests.push(url);
    return { ok: true, text: async () => "/* latin */ @font-face { src: url(other.woff2) }" };
  });
  return { faces, requests };
}
const settled = () => new Promise((done) => setImmediate(done));
const urlSha = (url: string) => sha(Buffer.from(url.replace(/^data:font\/woff2;base64,/, ""), "base64"));
const load = async (code: string) => import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));

test("the graphics take the bundled families from their files, and only another family from the network", { timeout: 120_000 }, async (t) => {
  const { outputFiles } = await build({ entryPoints: [join(root, "core/src/fonts.ts")], bundle: true, write: false,
    format: "esm", target: "es2022", loader: { ".woff2": "dataurl" }, logLevel: "silent" });
  const { loadFont } = await load(outputFiles[0].text);
  const { faces, requests } = page(t);
  // the starter's two (src/gfxItems.ts), as the font service serves them one weight at a time
  const starter = /fonts: \{ head: "([^"]+)", headWeight: (\d+), body: "([^"]+)", bodyWeight: (\d+) \}/.exec(read("core/src/gfxItems.ts"))!;
  assert.deepEqual(starter.slice(1), ["Archivo", "800", "Source Sans 3", "500"]);
  await loadFont("Gfx Head", starter[1], Number(starter[2]));
  await loadFont("Gfx Body", starter[3], Number(starter[4]));
  assert.deepEqual(faces.map((f) => [f.family, f.weight, urlSha(f.url)]), [
    ["Gfx Head", "800", fileSha("archivo-latin-800.woff2")],
    ["Gfx Body", "500", fileSha("source-sans-3-latin-500.woff2")],
  ]);
  await loadFont("Gfx Head", "Archivo", 800);
  assert.equal(faces.length, 2, "a loaded face is kept");
  await loadFont("a", "Archivo", 700);
  await loadFont("b", "Source Sans 3", 200);
  assert.equal(urlSha(faces[2].url), fileSha("archivo-latin-wght.woff2"));
  assert.equal(urlSha(faces[3].url), fileSha("source-sans-3-latin-wght.woff2"));
  assert.deepEqual(requests, []);
  await loadFont("c", "Another Family", 600);
  assert.equal(requests.length, 1);
  assert.match(requests[0], /family=Another\+Family:wght@600/);
  assert.equal(faces[4].url, "other.woff2");
});

test("a font that cannot be fetched stops the render within 30 s and is named", { timeout: 120_000 }, async (t) => {
  const { outputFiles } = await build({ entryPoints: [join(root, "core/src/fonts.ts")], bundle: true, write: false,
    format: "esm", target: "es2022", loader: { ".woff2": "dataurl" }, logLevel: "silent" });
  const { loadFont } = await load(outputFiles[0].text + "\n// fails");
  let arrive = async () => {};
  const { faces } = page(t, () => arrive());
  // the clock: each limit is noted, and runs out when the test says so
  const limits: { ms: number; end: () => void }[] = [];
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    const control = new AbortController();
    limits.push({ ms, end: () => control.abort(new DOMException("signal timed out", "TimeoutError")) });
    return control.signal;
  });
  const answers = globalThis.fetch;
  const never = () => new Promise<never>(() => {});
  const named = (reason: RegExp) => (error: Error) => {
    assert.match(error.message, /^src\/gfxItems\.ts: .*"Another Family" 600/);
    assert.match(error.message, reason);
    return true;
  };
  const attempt = () => loadFont("c", "Another Family", 600) as Promise<void>;
  const outOfTime = async (count: number) => {
    const failed = assert.rejects(attempt(), named(/TimeoutError/));
    for (let i = 0; i < 50 && limits.length < count; i++) await settled();
    assert.deepEqual(limits.map((l) => l.ms), Array(count).fill(30_000));
    await settled();
    limits.at(-1)!.end();
    await failed;
    limits.length = 0;
  };

  // the stylesheet: refused, unreachable, silent
  globalThis.fetch = (async () => ({ ok: false, status: 400 })) as never;
  await assert.rejects(attempt(), named(/HTTP 400/));
  globalThis.fetch = (async () => { throw new TypeError("Failed to fetch"); }) as never;
  await assert.rejects(attempt(), named(/Failed to fetch/));
  limits.length = 0;
  globalThis.fetch = ((_: string, init?: RequestInit) => new Promise((_done, fail) => {
    init?.signal?.addEventListener("abort", () => fail(init.signal!.reason));
  })) as never;
  await outOfTime(1);
  // the font file: broken, silent
  globalThis.fetch = answers;
  arrive = async () => { throw new DOMException("A network error occurred.", "NetworkError"); };
  await assert.rejects(attempt(), named(/NetworkError/));
  limits.length = 0;
  arrive = never;
  await outOfTime(2);
  assert.equal(faces.length, 0);
  // a bundled font has no limit
  arrive = async () => {};
  await loadFont("a", "Archivo", 800);
  assert.equal(limits.length, 0);
});

/** What CSS accepts as `font-family`: quoted names, or bare names whose every part is an identifier (no leading digit). */
const FAMILY = String.raw`(?:"[^"\\\n]+"|'[^'\\\n]+'|-?[A-Za-z_][\w-]*(?: +-?[A-Za-z_][\w-]*)*)`;
const validFamily = (value: string) => new RegExp(`^${FAMILY}(?: *, *${FAMILY})*$`).test(value);

test("the font-family check knows a name CSS drops", { timeout: 10_000 }, () => {
  for (const good of ["Archivo", "Source Sans Three", '"Source Sans 3"', "'Source Sans 3', sans-serif"]) assert.ok(validFamily(good), good);
  for (const bad of ["Source Sans 3", "", '"Archivo', "Archivo, Source Sans 3", '""Archivo""']) assert.ok(!validFamily(bad), bad);
});

/** src/Brand.tsx as a project bundles it, with stand-ins for Remotion and React (an element is its type and props). */
async function brandCode(more: Record<string, string> = {}) {
  const stubs: Record<string, string> = {
    "remotion": `export const delayRender = () => { globalThis.held = (globalThis.held ?? 0) + 1; return 0; };
      export const useCurrentFrame = () => globalThis.frame, useVideoConfig = () => ({ width: 1920, height: 1080 });
      export const interpolate = (x, [a, b]) => Math.min(1, Math.max(0, (x - a) / (b - a))), staticFile = (name) => name;
      export const continueRender = () => { globalThis.held--; }; export const cancelRender = (e) => { throw e; };
      export const AbsoluteFill = "div", Img = "img";`,
    "react/jsx-runtime": "export const jsx = (type, props) => ({ type, props }), jsxs = jsx;",
    "./motion": "export const DURATION_IN_FRAMES = 300, FPS = 30;",
    ...more,
  };
  const { outputFiles } = await build({
    entryPoints: [join(root, "adapters/remotion/src/Brand.tsx")], bundle: true, write: false, format: "esm", target: "es2022",
    jsx: "automatic", loader: { ".woff2": "dataurl" }, logLevel: "silent",
    // a project has the adapter's files and the core's in one src/
    plugins: [{ name: "project", setup(b) {
      b.onResolve({ filter: /.*/ }, (args) => {
        if (args.path in stubs) return { path: args.path, namespace: "stub" };
        if (args.path === "./brand.json") return { path: join(root, "core/src/brand.json") };
        if (args.path === "./fontFiles") return { path: join(root, "core/src/fontFiles.ts") };
      });
      b.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({ contents: stubs[args.path] }));
    } }],
  });
  return outputFiles[0].text;
}

test("the branding layer keeps its family names, weights and characters, from the bundled files", { timeout: 120_000 }, async (t) => {
  const code = await brandCode();
  const arrive: (() => void)[] = [];
  const { faces, requests } = page(t, () => new Promise<void>((done) => { arrive.push(done); }));
  const held = () => (globalThis as { held?: number }).held;
  t.after(() => { Reflect.deleteProperty(globalThis, "held"); });
  await load(code + "\n// waits");
  await settled();
  assert.equal(arrive.length, 4);
  assert.equal(held(), 4, "the render is held while the files load");
  assert.equal(faces.length, 0);
  arrive[0]();
  await settled();
  assert.equal(held(), 3, "one file ends one hold");
  for (const done of arrive.slice(1)) done();
  await settled();
  const latin = "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD";
  const [archivo, source] = [fileSha("archivo-latin-wght.woff2"), fileSha("source-sans-3-latin-wght.woff2")];
  assert.deepEqual(faces.map((f) => [f.family, f.weight, f.style, f.unicodeRange, urlSha(f.url)]), [
    ["Archivo", "500", "normal", latin, archivo],
    ["Archivo", "800", "normal", latin, archivo],
    ["Source Sans 3", "400", "normal", latin, source],
    ["Source Sans 3", "500", "normal", latin, source],
  ]);
  assert.equal(held(), 0, "every hold ends once its file is in");
  assert.deepEqual(requests, []);
});

test("every text of the branding layer names a loaded family in a form CSS accepts", { timeout: 120_000 }, async (t) => {
  const code = await brandCode();
  const { faces } = page(t);
  t.after(() => { for (const key of ["held", "frame"]) Reflect.deleteProperty(globalThis, key); });
  const { Brand, BRAND, BRAND_FRAMES } = await load(code + "\n// draws");
  await settled();
  Object.assign(BRAND.card, { tagline: ["plain", "bold"], byLogo: "by.svg" }); // the texts the starter leaves out
  const used = new Map<string, Set<string>>();
  const visit = (node: unknown, family?: string): void => {
    if (Array.isArray(node)) return node.forEach((child) => visit(child, family));
    if (typeof node === "string" && node.trim()) {
      assert.ok(family, `"${node}" has no font`);
      used.set(family, (used.get(family) ?? new Set()).add(node));
    } else if (node && typeof node === "object") {
      const { style, children } = (node as { props: { style?: { fontFamily?: string }; children?: unknown } }).props;
      visit(children, style?.fontFamily ?? family);
    }
  };
  for (let frame = 0; frame < BRAND_FRAMES; frame++) {
    (globalThis as { frame?: number }).frame = frame;
    visit(Brand());
  }
  const texts = [...used.values()].flatMap((set) => [...set]);
  for (const text of [BRAND.eyebrow, ...BRAND.title, BRAND.lower, BRAND.card.lead, BRAND.card.pre, BRAND.card.wordmark, "plain", "bold", "by"]) {
    assert.ok(texts.includes(text), `"${text}" was not drawn`);
  }
  for (const family of used.keys()) assert.ok(validFamily(family), `font-family: ${family}`);
  assert.deepEqual([...used.keys()].map((family) => family.replaceAll('"', "")).sort(), [...new Set(faces.map((f) => f.family))].sort());
});

test("the branding layer quotes a family name that holds a quote or a backslash", { timeout: 120_000 }, async (t) => {
  const families = ['The "Big" Sans', "Back\\slash 3"];
  const code = await brandCode({ "./fontFiles": `export const LATIN = "U+0000-00FF",
    ARCHIVO = { family: ${JSON.stringify(families[0])}, url: "a.woff2" }, SOURCE_SANS = { family: ${JSON.stringify(families[1])}, url: "b.woff2" };` });
  const { faces } = page(t);
  t.after(() => { for (const key of ["held", "frame"]) Reflect.deleteProperty(globalThis, key); });
  const { Brand, BRAND_FRAMES } = await load(code + "\n// quotes");
  await settled();
  assert.deepEqual([...new Set(faces.map((f) => f.family))], families, "the faces keep the plain names");
  const used = new Set<string>();
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== "object") return;
    const { style, children } = (node as { props: { style?: { fontFamily?: string }; children?: unknown } }).props;
    if (style?.fontFamily) used.add(style.fontFamily);
    visit(children);
  };
  for (let frame = 0; frame < BRAND_FRAMES; frame++) {
    (globalThis as { frame?: number }).frame = frame;
    visit(Brand());
  }
  assert.deepEqual([...used].sort(), ['"Back\\\\slash 3"', '"The \\"Big\\" Sans"']);
});

test("each page build puts the font files inside the page", { timeout: 10_000 }, () => {
  for (const file of ["adapters/hyperframes/scripts/hf-build.mts", "adapters/playcanvas/scripts/pc-render.mts", "review/src/build.mts"]) {
    assert.match(read(file), /loader: \{ "\.woff2": "dataurl" \}/, file);
  }
  for (const file of ["core/src/gfx.ts", "adapters/playcanvas/src/pc/gfxPc.ts"]) {
    assert.match(read(file), /import \{ loadFont \} from "\.\.?\/fonts\.ts";/, file);
  }
});

test("the HyperFrames composition carries the licenses of the fonts inside its page", { timeout: 120_000 }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hf-fonts-"));
  t.after(() => removeTempProject(dir));
  for (const part of ["core", "adapters/hyperframes"]) for (const name of ["src", "scripts", "package.json"]) {
    const from = join(root, part, name);
    if (existsSync(from)) cpSync(from, join(dir, name), { recursive: true });
  }
  for (const name of ["scene.json", "generated"]) cpSync(join(RADIX_FIXTURE, "src", name), join(dir, "src", name), { recursive: true });
  for (const name of ["public", "tools/out"]) mkdirSync(join(dir, name), { recursive: true });
  writeFileSync(join(dir, "public/scene.ply"), "ply\n");
  writeFileSync(join(dir, "tools/out/track.json"), JSON.stringify({ format: "splat-walkthrough-track", fps: 30, frameCount: 1, frames: [] }));
  ensureTempNodeModules(dir);
  for (let build = 0; build < 2; build++) { // it is built again before every render
    const run = spawnSync(process.execPath, ["scripts/hf-build.mts"], { cwd: dir, encoding: "utf8", timeout: 50_000 });
    assert.equal(run.status, 0, run.stderr + run.stdout);
  }
  const assets = join(dir, "hyperframes/assets");
  assert.match(readFileSync(join(assets, "app.js"), "utf8"), /data:font\/woff2;base64,/);
  const texts = readdirSync(fonts).filter((name) => !name.endsWith(".woff2"));
  assert.deepEqual(texts.sort(), ["NOTICE.md", "OFL-Archivo.txt", "OFL-SourceSans3.txt"]);
  assert.deepEqual(readdirSync(join(assets, "fonts")).sort(), texts);
  for (const name of texts) assert.deepEqual(readFileSync(join(assets, "fonts", name)), readFileSync(join(fonts, name)), name);
});
