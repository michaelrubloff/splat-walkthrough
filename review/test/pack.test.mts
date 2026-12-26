import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { test, type TestContext } from "node:test";
import { packProject, scanSplats, standFilm, type PackOptions } from "../src/pack.mts";
import { addDraft, checkNewDraft } from "../src/drafts.mts";
import { buildFilm } from "../src/film.mts";
import { addNote } from "../src/notes.mts";
import { filmOf, readPack, readStandFilm } from "../src/page/stand/standState.ts";
import type { FilmDoc } from "../src/film-types.ts";
import { REPO } from "../../tutorial/lib/levels.mts";
import { SAMPLE_NOTE, SLOW, WAIT_MS } from "./helpers.mts";
import { applyStatements, tempFolder, tinyPly, tutorialProject } from "./tutorialProject.mts";

const MARK = "PrivateMarker";
const credit = "Someone <b>& co</b>", license = "CC BY-NC 4.0";

function addLook(dir: string, id = "first-snow", change: Record<string, unknown> = {}) {
  mkdirSync(join(dir, "src/looks"), { recursive: true });
  const look = JSON.parse(readFileSync(resolve(REPO, "tutorial/looks/first-snow.json"), "utf8"));
  writeFileSync(join(dir, "src/looks", id + ".json"), JSON.stringify({ ...look, id, ...change }));
}
const allFiles = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter(e => e.isFile()).map(e => join(e.parentPath, e.name)).sort();
const quiet = (t: TestContext, dir: string, more: Partial<PackOptions> = {}) => {
  const lines: string[] = [];
  const out = join(tempFolder(t, "pack-"), "out");
  return { out, lines, run: (extra: Partial<PackOptions> = {}) => packProject({ project: dir, out, credit, license, say: l => lines.push(l), ...more, ...extra }) };
};

test("a pack holds the page, the film and the scan, and names every file with its hash", SLOW, async t => {
  const dir = tutorialProject(t);
  addLook(dir);
  addLook(dir, "broken", { effects: [{ kind: "snow", grow: 4, surprise: 1 }] });
  const p = quiet(t, dir);
  await p.run({ title: "A street" });
  assert.deepEqual(readdirSync(p.out).sort(), ["LICENSES.txt", "film.json", "index.html", "pack.json", "scan", "scan-worker.js", "serve.mjs", "viewer.css", "viewer.js"]);
  const pack = JSON.parse(readFileSync(join(p.out, "pack.json"), "utf8"));
  for (const [name, { bytes, sha256 }] of Object.entries<{ bytes: number; sha256: string }>(pack.files)) {
    const data = readFileSync(join(p.out, name));
    assert.equal(data.length, bytes, name);
    assert.equal(createHash("sha256").update(data).digest("hex"), sha256, name);
  }
  assert.equal(Object.keys(pack.files).length, 8);
  assert.equal(pack.credit, credit);
  assert.equal(pack.scan.splats, 2);
  assert.match(pack.renderer.radix, /^\d+\.\d+\.\d+/);
  readPack(pack);
  const film = filmOf(readStandFilm(JSON.parse(readFileSync(join(p.out, "film.json"), "utf8"))));
  assert.deepEqual(film.looks!.map(l => l.id), ["first-snow"]);
  assert.match(p.lines.join("\n"), /broken.*left out/);
  const notices = readFileSync(join(p.out, "LICENSES.txt"), "utf8");
  for (const word of ["Apache License", "Copyright 2026", "three.js authors", "Morph Lab", license]) assert.ok(notices.includes(word), word);
});

test("the same project gives the same bytes", SLOW, async t => {
  const dir = tutorialProject(t);
  addLook(dir);
  const a = quiet(t, dir), b = quiet(t, dir);
  await a.run();
  await b.run();
  const read = (out: string) => allFiles(out).map(f => [f.slice(out.length), createHash("sha256").update(readFileSync(f)).digest("hex")]);
  assert.deepEqual(read(a.out), read(b.out));
});

/** The same folder by another name. A junction needs no rights on Windows. */
const linkTo = (t: TestContext, dir: string) => {
  const link = join(tempFolder(t, "link-"), "linked");
  symlinkSync(dir, link, "junction");
  return link;
};

test("nothing private of the project is in a pack, whatever name the project is reached by", SLOW, async t => {
  const dir = tutorialProject(t);
  addLook(dir);
  const film = join(dir, "src/blocking.ts");
  // A subject, the folder, the notes, the drafts, the package and the brand all carry the word.
  writeFileSync(film, readFileSync(film, "utf8").replaceAll("north", MARK));
  const scene = JSON.parse(readFileSync(join(dir, "src/scene.json"), "utf8"));
  writeFileSync(join(dir, "src/scene.json"), JSON.stringify({ ...scene, name: MARK, ply: `/secret/${MARK}.ply`, room: { ...scene.room, note: MARK } }));
  for (const file of ["README.md", "STATE.md"]) writeFileSync(join(dir, file), MARK);
  writeFileSync(join(dir, "src/reviewMarks.ts"), `export const REVIEW_MARKS = [{ t: 1, label: "${MARK}" }];\n`);
  const brand = readFileSync(join(dir, "src/brand.json"), "utf8");
  // Every text of the brand that is not a color.
  writeFileSync(join(dir, "src/brand.json"), brand.replace(/: "(?!#|rgb)[^"]*"/g, `: "${MARK}"`));
  assert.notEqual(readFileSync(join(dir, "src/brand.json"), "utf8"), brand);
  addNote(dir, { ...SAMPLE_NOTE, text: MARK });
  addDraft(dir, checkNewDraft({ item: null, cue: null, text: MARK, t: 1, frame: 30, anchor: null, where: SAMPLE_NOTE.where, point: null, active: SAMPLE_NOTE.active }));
  writeFileSync(join(dir, "package.json"), readFileSync(join(dir, "package.json"), "utf8").replaceAll("queensboro-tutorial", MARK.toLowerCase()));
  assert.ok(JSON.stringify(await buildFilm(dir)).includes(MARK), "the full film document does hold the word");
  const check = async (project: string) => {
    const p = quiet(t, project);
    await p.run();
    for (const file of allFiles(p.out)) {
      const text = readFileSync(file, "latin1").toLowerCase();
      assert.ok(!text.includes(MARK.toLowerCase()), file);
      assert.ok(!text.includes("queensboro-tutorial"), file);
      for (const at of [dir, project]) assert.ok(!text.includes(dirname(at).replaceAll("\\", "/").toLowerCase()), file);
    }
  };
  await check(dir);
  await check(linkTo(t, dir));
  // The source folder alone can be a link too.
  const src = join(tempFolder(t, "src-"), "src");
  renameSync(join(dir, "src"), src);
  symlinkSync(src, join(dir, "src"), "junction");
  // The folder's own packages are not above the moved source, so they come by the review window's copy.
  symlinkSync(resolve(REPO, "review/node_modules"), join(dirname(src), "node_modules"), "junction");
  await check(dir);
});

test("a project file with text of its own stops the pack instead of going into it", SLOW, async t => {
  const dir = tutorialProject(t), p = quiet(t, dir);
  // The scene settings under another name, as a link to a file elsewhere gives them to the page build.
  writeFileSync(join(dir, "src/mine.json"), readFileSync(join(dir, "src/scene.json")));
  const phone = join(dir, "src/phone.ts");
  writeFileSync(phone, `import MINE from "./mine.json" with { type: "json" };\n${readFileSync(phone, "utf8")}\nconsole.log(MINE);\n`);
  await assert.rejects(p.run(), /mine\.json/);
  assert.deepEqual(readdirSync(dirname(p.out)), []);
});

test("--out inside the project is refused by any name of either folder", SLOW, async t => {
  const dir = tutorialProject(t), link = linkTo(t, dir), p = quiet(t, dir);
  const before = allFiles(join(dir, "public"));
  for (const [project, out] of [[dir, join(link, "public/pack")], [link, join(dir, "public/pack")], [link, join(link, "public/pack")]]) {
    await assert.rejects(p.run({ project, out }), /inside the project/);
  }
  assert.deepEqual(allFiles(join(dir, "public")), before);
});

test("a viewer pack refuses installed snow by name with or without a sky", SLOW, async t => {
  for (const sky of [undefined, "dome.ply"]) {
    const dir = tutorialProject(t), scene = join(dir, "src/scene.json");
    writeFileSync(join(dir, "public/snow.ply"), tinyPly());
    if (sky) writeFileSync(join(dir, "public", sky), tinyPly());
    writeFileSync(scene, JSON.stringify({ ...JSON.parse(readFileSync(scene, "utf8")), sky, added: ["snow.ply"] }));
    const p = quiet(t, dir);
    await assert.rejects(p.run(), { message: 'This film has the added file "snow.ply". The viewer pack cannot show built snow yet.' });
    assert.deepEqual(readdirSync(dirname(p.out)), []);
  }
});

test("a sky that is not a PLY is refused by name", SLOW, async t => {
  const withSky = (name: string) => {
    const dir = tutorialProject(t), scene = join(dir, "src/scene.json");
    writeFileSync(join(dir, "public", name), tinyPly());
    writeFileSync(scene, JSON.stringify({ ...JSON.parse(readFileSync(scene, "utf8")), sky: name }));
    return quiet(t, dir);
  };
  const other = withSky("sky.spz");
  await assert.rejects(other.run(), /sky\.spz.*PLY/);
  assert.deepEqual(readdirSync(dirname(other.out)), []);
  const ply = withSky("dome.PLY");
  await ply.run();
  assert.deepEqual(readdirSync(join(ply.out, "scan")).sort(), ["scene.ply", "sky.ply"]);
});

test("a new field of the film document does not reach a pack by itself", SLOW, async t => {
  const film = await buildFilm(tutorialProject(t));
  const extended = { ...film, secret: 1, track: { ...film.track, secret: 1, camera: { ...film.track.camera } } } as FilmDoc;
  const out = standFilm(extended, [], "scene.ply");
  assert.doesNotMatch(JSON.stringify(out), /secret/);
  assert.deepEqual(Object.keys(out).sort(), ["background", "durationS", "format", "fxKey", "looks", "move", "supports", "track", "version"]);
  assert.deepEqual(out.track.film?.places.map(p => [p.name, p.files]), [["place", ["scene.ply"]]]);
  assert.equal(out.track.source, "");
});

test("another form of the scan ships under its own name, and a different count is said out loud", SLOW, async t => {
  const dir = tutorialProject(t);
  const spz = join(tempFolder(t), "cut.spz");
  const head = Buffer.alloc(16);
  head.writeUInt32LE(0x5053474e, 0); head.writeUInt32LE(3, 4); head.writeUInt32LE(1, 8);
  writeFileSync(spz, gzipSync(head));
  assert.equal(await scanSplats(spz), 1);
  const v4 = join(dirname(spz), "v4.spz");
  head.writeUInt32LE(4, 4); head.writeUInt32LE(77, 8);
  writeFileSync(v4, head);
  assert.equal(await scanSplats(v4), 77);
  const p = quiet(t, dir);
  await p.run({ scan: spz });
  assert.deepEqual(readdirSync(join(p.out, "scan")), ["scene.spz"]);
  assert.ok(!existsSync(join(p.out, "scan-worker.js")), "only a PLY needs the worker");
  assert.match(p.lines.join("\n"), /1 splats.*2/);
});

test("every address in the page is relative, so a pack works from any folder", SLOW, () => {
  const page = resolve(import.meta.dirname, "../src/page/stand");
  const html = readFileSync(join(page, "index.html"), "utf8");
  const addresses = [...html.matchAll(/(?:src|href)="([^"]*)"/g)].map(m => m[1]);
  assert.deepEqual(addresses, ["viewer.css", "viewer.js"]);
  assert.match(html, /Content-Security-Policy" content="default-src 'none'; script-src 'self';/);
  assert.doesNotMatch(html, /unsafe|https?:|<script>|style="/);
  assert.doesNotMatch(readFileSync(join(page, "stand.css"), "utf8"), /url\(|@import/);
});

test("each film a pack cannot show is refused by name, and leaves nothing behind", SLOW, async t => {
  const film = await buildFilm(tutorialProject(t));
  const refuse = (change: (f: FilmDoc) => void) => { const f = structuredClone(film); change(f); return () => standFilm(f, [], "scene.ply"); };
  const place = film.track.film!.places[0];
  assert.throws(refuse(f => { f.values!.graphics = [{ name: "sign" }] as never; }), /graphics/);
  assert.throws(refuse(f => { f.values = undefined; }), /engine_sync/);
  assert.throws(refuse(f => { f.track.film!.places.push(place); }), /one place/);
  assert.throws(refuse(f => { f.track.film!.portals = [{}] as never; }), /portal/);
  assert.throws(refuse(f => { f.project.engine = "playcanvas"; }), /PlayCanvas/);
  assert.throws(refuse(f => { f.supports.sky = false; }), /engine_sync/);
  assert.throws(refuse(f => { f.track.fx = { items: [{ kind: "morph" }], glow: 0, glowKey: 1 } as never; }), /morph/);
  assert.throws(refuse(f => { f.track.fx = { items: [{ kind: "formation" }], glow: 0, glowKey: 1 } as never; }), /formation/);
  assert.throws(refuse(f => { f.track.fx = { items: [{ kind: "fog" }], glow: 0, glowKey: 1 } as never; }), /fog/);
  assert.throws(refuse(f => { f.track.fx = { items: [{ kind: "hologram" }], glow: 0, glowKey: 1 } as never; }), /hologram/);

  const dir = tutorialProject(t), p = quiet(t, dir), parent = dirname(p.out);
  const cases: [RegExp, Partial<PackOptions>][] = [
    [/--credit/, { credit: " " }], [/--license/, { license: "" }], [/no look.*rain/i, { looks: ["rain"] }],
    [/one line/, { title: "a\nb" }], [/PLY or SPZ/, { scan: join(dir, "README.md") }], [/no file/i, { scan: join(dir, "missing.ply") }],
    [/not a film project/, { project: parent }], [/inside the project/, { out: join(dir, "public/pack") }],
  ];
  for (const [message, extra] of cases) await assert.rejects(p.run(extra), message);
  assert.deepEqual(readdirSync(parent), []);
  mkdirSync(p.out);
  writeFileSync(join(p.out, "mine.txt"), "mine");
  await assert.rejects(p.run(), /not empty/);
  assert.deepEqual(allFiles(parent), [join(p.out, "mine.txt")]);
});

test("the command packs into an empty folder and prints how to open it", SLOW, t => {
  const dir = tutorialProject(t);
  applyStatements(dir, 'export const EFFECTS: FxCue[] = [{ kind: "snow", at: 1, grow: 4 }];');
  const out = tempFolder(t, "pack-cli-");
  const run = (...args: string[]) => spawnSync(process.execPath, [resolve(REPO, "review/review.mts"), "pack", dir, ...args], { encoding: "utf8", timeout: WAIT_MS });
  const missing = run("--out", out);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /^pack: .*--credit/);
  const r = run("--out", out, "--credit", credit, "--license", license);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /node .*serve\.mjs/);
  assert.match(r.stdout, /Nothing was uploaded/);
  assert.equal(readStandFilm(JSON.parse(readFileSync(join(out, "film.json"), "utf8"))).track.fx?.items.length, 1);
  assert.equal(statSync(join(out, "scan/scene.ply")).size, tinyPly().length);
});
