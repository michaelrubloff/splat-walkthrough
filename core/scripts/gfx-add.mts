// Run from the project folder: node scripts/gfx-add.mts --fields arrow
import { execFileSync } from "node:child_process";
import {
  closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  anchorOf, applySet, chooseDesign, engineRefusal, insertEntries, parseArgs, pieceName, preconditionWarnings, readNotes,
  alongWalk, capturedAtStart, groundAgreement, groundQuality, lastHeading, nextTurnTarget, walkPath,
  type AddRequest, type Note, type PaintGrid, type Piece,
} from "../src/gfxAdd.ts";
import { designOf } from "../src/gfxDesign.ts";
import type { GfxConfig, GfxItem, PaintItem, RouteItem } from "../src/gfxPlan.ts";
import { entrySource, RECIPES, SHARED_FIELDS, type FromNoteKind, type RecipeInput, type UV } from "../src/kinds/recipes.ts";
import { readPlace } from "../src/place.ts";
import { treatmentsFor } from "../src/themes.ts";

const itemsFile = "src/gfxItems.ts";
const savedFile = "tools/out/gfx/pieces.json";
const read = (file: string) => readFileSync(file, "utf8");
const json = (file: string) => JSON.parse(read(file).replace(/^\uFEFF/, ""));
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

function recipeFor(kind: string) {
  const refusal = engineRefusal("", kind, undefined, false);
  if (refusal) throw new Error(refusal);
  return RECIPES[kind as FromNoteKind];
}

function checkEngine(engine: string, kind: string, design: string | undefined, fit: boolean) {
  const refusal = engineRefusal(engine, kind, design, fit);
  if (refusal) throw new Error(refusal);
}

function pinned(notes: Note[], id: number) {
  const result = anchorOf(notes, id);
  if ("ask" in result) throw new Error(result.ask);
  return result;
}

function pythonTool(tool: string, args: string[]) {
  try {
    return execFileSync(process.env.PYTHON || "python", ["-I", `tools/${tool}.py`, ...args],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    const detail = (error as { stderr?: string }).stderr?.trim().split(/\r?\n/).at(-1);
    throw new Error(detail || message(error));
  }
}

async function projectWalk() {
  const motion = await import("../src/motion.ts");
  const { frameInputs, PHONE } = await import("../src/track.ts");
  const { roomToWorld } = await import("../src/room.ts");
  const { floorAt } = await import("../src/floor.ts");
  const cam = { ...PHONE, hFov: motion.FRAME_HFOV };
  const poses = Array.from({ length: motion.DURATION_IN_FRAMES }, (_, f) => ({ pos: frameInputs(f, motion, cam).pos }));
  const path = walkPath(poses, 0);
  const frameAt = (t: number) => Math.max(0, Math.min(path.length - 1, Math.round(t * motion.FPS)));
  const passes = motion.waypointPasses;
  // The lens can sway during the final hold even after the walker has arrived.
  const travel = path.slice(0, frameAt(passes.at(-1)!.passedAt) + 1);
  let timeline: ReturnType<typeof motion.timelineForTools> | undefined;
  return { path, travel, passes, frameAt,
    floor(frame: number) {
      timeline ??= motion.timelineForTools();
      const { y, base } = timeline.perFrame[frame];
      const lensAboveFloor = y - base; // includes the walk's phone drop, or the configured glide height
      return poses[frame].pos[1] - lensAboveFloor;
    },
    datum(p: UV) { return floorAt(...roomToWorld(p.u, p.v)); },
  };
}
type Walk = Awaited<ReturnType<typeof projectWalk>>;

function clearance(anchor: UV, heading: UV, above?: number) {
  const args = [0, 0.25, -0.25].flatMap(d => [String(anchor.u - d * heading.v), String(anchor.v + d * heading.u)]);
  if (above !== undefined) args.push("--above", String(above));
  const lines = pythonTool("vclear", args).split(/\r?\n/).filter(line => line.startsWith("UV ("));
  if (lines.length !== 3) throw new Error("Expected three vclear measurements.");
  return lines.map(line => {
    const match = /; ground ([+-](?:\d+\.\d+|nan)) m; /.exec(line);
    if (!match) throw new Error(line);
    const under = /; underside overhead (\d+\.\d+) m;/.exec(line);
    return { ground: Number(match[1]), underside: under ? Number(under[1]) : NaN };
  });
}

function measureGround(piece: Piece, name: string, anchor: UV, heading: UV, walk: Walk, frame: number) {
  if (piece.ground !== undefined && piece.kind !== "dimension") return { ground: piece.ground };
  let samples = clearance(anchor, heading);
  const fallback = piece.ground === undefined && samples.some(p => Number.isNaN(p.ground)) ? walk.floor(frame) : undefined;
  if (fallback !== undefined) console.log(`${name}  vclear ground +nan; using the walk floor at frame ${frame}: ${fallback.toFixed(3)} m.`);
  const result = groundAgreement(samples.map(p => Number.isNaN(p.ground) ? fallback ?? NaN : p.ground));
  if (piece.ground === undefined) {
    if (!result.ok) throw new Error(`Ground samples differ by ${result.spread.toFixed(3)} m (limit 0.03 m).`);
    if (fallback === undefined) console.log(`${name}  ground ${result.ground.toFixed(3)} m, three points within ${(result.spread * 1000).toFixed(0)} mm.`);
  }
  const ground = piece.ground ?? result.ground;
  let underside: number | undefined;
  if (piece.kind === "dimension") {
    // On an upper level the default overhead search can find the floor itself.
    if (ground > 1) samples = clearance(anchor, heading, ground + 2.5);
    const top = groundAgreement(samples.map(p => p.underside));
    if (!top.ok || !(top.ground > ground)) throw new Error("No agreeing measured underside above the ground at the three points.");
    underside = top.ground;
    console.log(`${name}  underside ${underside.toFixed(2)} m.`);
  }
  return { ground, underside, fallback };
}

type Line = { from: UV; to: UV };
const groundFile = (name: string) => `src/generated/paint_${name}.json`;

function measureRoadSurface(name: string, line: Line, lane: number, center: number | undefined, fallback?: number, probe = false) {
  const path = groundFile(name);
  const original = existsSync(path) ? read(path) : undefined;
  const { from, to } = line;
  try {
    for (let attempt = 0; ; attempt++) {
      const half = Math.max(lane / 2 + 0.05, lane / 2 + 0.30 - 0.05 * attempt);
      const args = [`${from.u},${from.v}`, `${to.u},${to.v}`, "--name", name, "--half", String(+half.toFixed(5))];
      if (probe) args.push("--pad", "0", "--no-detect");
      if (attempt || center !== undefined) {
        const tight = attempt > 0 || fallback !== undefined;
        const lo = (center ?? 0) - (tight ? 0.06 : 0.45), hi = (center ?? 0) + (tight ? 0.08 : 0.45);
        const slab = `${+lo.toFixed(5)},${+hi.toFixed(5)}`;
        args.push("--slab", slab);
        if (attempt) console.log(`${name}  roadsurface rerun ${attempt}: --half ${half.toFixed(2)} --slab ${slab}`);
      }
      let output: string;
      try {
        output = pythonTool("roadsurface", args);
      } catch (error) {
        if (fallback !== undefined && /no ground (?:splats|surface) found/i.test(message(error))) {
          throw new Error(`No captured floor splats near ${fallback.toFixed(3)} m at the anchor. ${message(error)}`);
        }
        throw error;
      }
      if (/^wrote (\S+) \(\d+ KB\): /m.exec(output)?.[1] !== path) throw new Error(`roadsurface did not report writing ${path}.`);
      const source = read(path);
      const grid: PaintGrid = JSON.parse(source);
      if (fallback !== undefined) {
        if (!grid.captured) throw new Error("Coverage unknown: the older roadsurface grid cannot verify the walk floor at the anchor.");
        if (!capturedAtStart(grid, fallback)) throw new Error(`No captured floor splats near ${fallback.toFixed(3)} m at the anchor.`);
      }
      if (probe) return;
      const { coverage, uncaptured, outlierCells } = groundQuality(grid, lane);
      if (outlierCells && attempt < 3) continue;
      const spans = uncaptured.map(([lo, hi]) => `${lo.toFixed(2)}–${hi.toFixed(2)} m`).join(", ");
      const summary = coverage === null ? "coverage unknown (no capture data)" : `${(coverage * 100).toFixed(1)}% captured`;
      const quality = `${name}  ${summary}, ${outlierCells} outlier cells${spans ? "; uncaptured along " + spans : ""}.`;
      if (outlierCells || (coverage !== null && coverage < 0.75)) console.warn(`${quality} Consider a shorter or moved piece.`);
      else console.log(quality);
      return source;
    }
  } finally {
    // The Python tool writes directly to the import path. Stage only a validated piece for save().
    if (original === undefined) rmSync(path, { force: true });
    else replaceFile(path, original);
  }
}

function placementFor(piece: Piece, notes: Note[]) {
  const pin = (id: number | undefined, at: UV | undefined) => id === undefined ? at : pinned(notes, id).anchor;
  return {
    ...(piece.at ? { anchor: piece.at, t: 0 } : pinned(notes, piece.note!)),
    note: notes.find(n => n.id === piece.note),
    target: pin(piece.targetNote, piece.target),
    to: pin(piece.toNote, piece.to),
  };
}
type Placement = ReturnType<typeof placementFor>;

function pieceDirection(piece: Piece, placement: Placement, usesLine: boolean, walk: Walk, remaining: UV[], t: number) {
  const { anchor } = placement;
  if (piece.targetNote !== undefined && piece.target) throw new Error("Choose one of --target and --target-note.");
  let target = placement.target;
  if (!target && piece.kind === "arrow") {
    target = nextTurnTarget(walk.travel, anchor, walk.passes, t);
    if (target) console.log("No waypoint follows the note; aiming 3 m along the last heading.");
  }
  if (!usesLine) return target ? { target } : {};
  if ([piece.to, piece.toNote, piece.alongWalk].filter(x => x !== undefined).length !== 1) {
    throw new Error("Choose one endpoint with --to u,v, --to-note N or --along-walk L.");
  }
  let to = placement.to;
  if (piece.alongWalk !== undefined) {
    const result = alongWalk(remaining, anchor, piece.alongWalk, walk.travel);
    to = result.to;
    console.log(`${piece.kind}  walk strays ${result.stray.toFixed(2)} m from the straight line.${result.note ? " " + result.note : ""}`);
  }
  return { line: { from: anchor, to: to! } };
}

function checkPieces(names: string[]) {
  console.log(`${names.join(", ")}  projection and cover (not measured yet)`);
  return [];
}

function renderStills(names: string[]) {
  console.log(`sheet  ${names.join(", ")} (not measured yet)`);
  return null;
}

async function inputFor(piece: Piece, name: string, design: string | undefined, placement: Placement, walk: Walk) {
  const { anchor, t, note } = placement;
  const t0 = piece.t0 ?? t;
  const frame = note ? Math.max(0, Math.min(walk.path.length - 1, Math.round(note.frame))) : walk.frameAt(t0);
  const faceToward = piece.at ? walk.path[frame] : note?.where;
  const remaining = walk.travel.slice(Math.min(frame, walk.travel.length - 1));
  const recipe = recipeFor(piece.kind);
  const direction = pieceDirection(piece, placement, recipe.usesLine, walk, remaining, note?.t ?? t0);
  let heading: UV = { u: 1, v: 0 };
  if (piece.ground === undefined || piece.kind === "dimension") {
    if (remaining.some(p => p.u !== remaining[0].u || p.v !== remaining[0].v)) {
      const back = lastHeading([...remaining].reverse());
      heading = { u: -back.u, v: -back.v };
    } else heading = lastHeading(walk.travel);
  }
  const { ground, underside, fallback } = measureGround(piece, name, anchor, heading, walk, frame);
  // The controller checks PlayCanvas's use of ground on the original ribbon.
  const input: RecipeInput = {
    name, design, anchor, t0, faceToward, ground, underside, ...direction, text: piece.text, glyphs: piece.glyphs,
    groundImport: recipe.usesLine ? name.replaceAll("-", "_") + "_ground" : undefined,
  };
  let surface: string | undefined;
  const slabGround = fallback ?? piece.ground;
  const center = slabGround === undefined ? undefined : slabGround - walk.datum(anchor);
  if (input.line) {
    const { paintLayout, routeDefaults } = await import("../src/gfxPlan.ts");
    const item = recipe.build(input).item as PaintItem | RouteItem;
    const lane = item.kind === "paint" ? paintLayout(item).height : routeDefaults(item).lane;
    surface = measureRoadSurface(name, input.line, lane, center, fallback);
  } else if (fallback !== undefined) {
    const to = { u: anchor.u + 0.25 * heading.u, v: anchor.v + 0.25 * heading.v };
    measureRoadSurface(name, { from: anchor, to }, 0.5, center, fallback, true);
  }
  return { input, surface };
}

function replaceFile(file: string, content: string) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, content, "utf8");
    renameSync(tmp, file);
  } finally { rmSync(tmp, { force: true }); }
}

function save(source: string, updated: string, saved: Record<string, RecipeInput>, surfaces: Map<string, string>) {
  mkdirSync("tools/out/gfx", { recursive: true });
  const previous = new Map<string, string | undefined>();
  try {
    for (const [file, surface] of surfaces) {
      previous.set(file, existsSync(file) ? read(file) : undefined);
      replaceFile(file, surface);
    }
    replaceFile(itemsFile, updated);
    replaceFile(savedFile, JSON.stringify(saved, null, 2) + "\n");
  } catch (error) {
    replaceFile(itemsFile, source);
    for (const [file, original] of previous) {
      if (original === undefined) rmSync(file, { force: true });
      else replaceFile(file, original);
    }
    throw error;
  }
}

async function projectValidator() {
  const { filmCamFromMotion, resolveGfx } = await import("../src/gfxResolve.ts");
  const camera = filmCamFromMotion(await import("../src/motion.ts"));
  return (cfg: GfxConfig) => resolveGfx(cfg, camera);
}

async function run(request: AddRequest) {
  if (request.fields !== undefined) {
    const recipe = recipeFor(request.fields);
    for (const [name, line] of Object.entries({ ...SHARED_FIELDS, ...recipe.fields })) console.log(`${name}  ${line}`);
    return;
  }
  if (!request.pieces.length && !request.set.length && !request.stillsOnly) {
    throw new Error("Give --note N or --at u,v and --kind, or use --fields, --set or --stills-only.");
  }
  if (request.stillsOnly && !request.set.length) {
    const { GFX } = await import(pathToFileURL(resolve(itemsFile)).href) as { GFX: GfxConfig };
    renderStills(GFX.items.map(it => it.name));
    return;
  }
  const deps = json("package.json").dependencies ?? {};
  const engines = ["remotion", "hyperframes", "playcanvas"].filter(engine => Object.hasOwn(deps, engine));
  if (engines.length !== 1) throw new Error("Cannot identify the project engine from package.json dependencies.");
  const engine = engines[0];
  const placeFile = "src/place.json";
  const placeData = existsSync(placeFile) && json(placeFile);
  if (!placeData?.measured) throw new Error("Measure the place sheet first: python -I tools/placesheet.py");
  const place = readPlace(placeData);
  for (const warning of preconditionWarnings(existsSync("STATE.md") ? read("STATE.md") : "", json("src/brand.json"))) {
    console.warn(warning);
  }
  const { GFX } = await import(pathToFileURL(resolve(itemsFile)).href) as { GFX: GfxConfig };
  const { treatments } = treatmentsFor(GFX.theme);
  const source = read(itemsFile);
  let updated = source;
  const saved: Record<string, RecipeInput> = existsSync(savedFile) ? json(savedFile) : {};
  let notes: Note[] | undefined;
  const projectNotes = () => notes ??= existsSync("review/notes.json") ? readNotes(json("review/notes.json")) : [];
  const completed = new Set<string>();
  const surfaces = new Map<string, string>();
  let walk: Walk | undefined;
  let previewTokens = 0;
  let validate: Awaited<ReturnType<typeof projectValidator>> | undefined;

  async function build(kind: string, input: RecipeInput, surface?: string) {
    const built = recipeFor(kind).build(input);
    const item = { ...built.item } as GfxItem;
    checkEngine(engine, kind, item.design, !!GFX.fit);
    designOf(item);
    const imports = built.imports.map(({ name, path }) => `import ${name} from "${path}" with { type: "json" };`);
    for (const { path } of built.imports) {
      const file = resolve("src", path);
      const measured = surface ?? surfaces.get(file);
      Object.assign(item, { ground: measured === undefined ? json(file) : JSON.parse(measured) });
    }
    validate ??= await projectValidator();
    validate({ ...GFX, items: [item] });
    const src = entrySource(built);
    const result = insertEntries(updated, [{ name: input.name, src }], imports);
    if (request.dryRun) {
      const preview = [...imports, src].join("\n");
      console.log(preview);
      previewTokens += Math.ceil(preview.length / 4);
    }
    if ("paste" in result) {
      if (!request.dryRun) console.log(result.paste);
      throw new Error("Paste the imports at the top of src/gfxItems.ts and the entry in GFX.items (missing sentinel).");
    }
    updated = result.text;
    saved[input.name] = input;
    if (surface !== undefined) surfaces.set(resolve(groundFile(input.name)), surface);
    completed.add(input.name);
    console.log(`${input.name}  anchor (${input.anchor.u}, ${input.anchor.v}) ground ${input.ground} m  design ${item.design}  t0 ${item.t0}`);
  }

  function failed(name: string, error: unknown) {
    console.error(`${name}  ${message(error)}`);
    process.exitCode = 1;
  }
  const prepared: { piece: Piece; name: string; design?: string; placement: Placement }[] = [];
  for (const [index, piece] of request.pieces.entries()) {
    const name = pieceName(piece.note, piece.kind, index);
    try {
      checkEngine(engine, piece.kind, piece.design, !!GFX.fit);
      const choice = chooseDesign(piece.kind, piece.design, place, treatments);
      checkEngine(engine, piece.kind, choice.design, !!GFX.fit);
      if (choice.note) console.log(choice.note);
      const needsNotes = [piece.note, piece.toNote, piece.targetNote].some(id => id !== undefined);
      const placement = placementFor(piece, needsNotes ? projectNotes() : []);
      prepared.push({ piece, name, design: choice.design, placement });
    } catch (error) { failed(name, error); }
  }
  // A saved piece can also acquire a fitted design through --set in this batch.
  const editedNames = new Set(request.set.map(edit => edit.name));
  for (const name of editedNames) {
    const fresh = prepared.find(p => p.name === name);
    if (!fresh && !Object.hasOwn(saved, name)) continue;
    const base = fresh ?? { ...saved[name], ...saved[name].set };
    const edit = request.set.filter(e => e.name === name && e.field === "design").at(-1);
    const design = edit ? edit.value : base.design;
    try { checkEngine(engine, name.split("-").pop()!, design as string | undefined, !!GFX.fit); }
    catch (error) { failed(name, error); }
  }
  if (process.exitCode) return;

  for (const { piece, name, design, placement } of prepared) {
    try {
      walk ??= await projectWalk();
      const { input, surface } = await inputFor(piece, name, design, placement, walk);
      await build(piece.kind, input, surface);
    } catch (error) { failed(name, error); }
  }
  for (const name of editedNames) {
    try {
      if (!Object.hasOwn(saved, name)) throw new Error(`No saved input in ${savedFile}`);
      let input = saved[name];
      const kind = name.split("-").pop()!;
      const recipe = recipeFor(kind);
      const current = recipe.build(input).item;
      for (const edit of request.set.filter(edit => edit.name === name)) {
        if (![SHARED_FIELDS, recipe.fields, current].some(fields => Object.hasOwn(fields, edit.field)) && edit.field !== "until") {
          throw new Error(`Unknown ${kind} field "${edit.field}". See --fields ${kind}.`);
        }
        input = applySet(input, edit.field, edit.value);
      }
      await build(kind, input);
    } catch (error) { failed(name, error); }
  }
  if (request.dryRun) {
    const unpinned = request.pieces.some(piece => piece.at);
    const budget = unpinned ? " Allow roughly 45–60k for a first piece, plus any work to locate an unpinned point." : "";
    console.log(`Token estimate: about ${previewTokens} tokens of entry source (4 characters per token).${budget}`);
    return;
  }
  if (completed.size) {
    save(source, updated, saved, surfaces);
    checkPieces([...completed]);
    if (!request.noStills) {
      const names = request.stillsOnly ? new Set([...GFX.items.map(it => it.name), ...completed]) : completed;
      renderStills([...names]);
    }
  }
}

async function runWithLock(request: AddRequest) {
  const lock = itemsFile + ".gfx-add.lock";
  let fd: number;
  try {
    fd = openSync(lock, "wx");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(`another gfx-add is running; delete ${lock} if not`);
    }
    throw error;
  }
  const release = () => { closeSync(fd); rmSync(lock); };
  const interrupt = () => process.exit(130);
  const terminate = () => process.exit(143);
  process.once("exit", release);
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", terminate);
  try {
    await run(request);
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
    process.off("exit", release);
    release();
  }
}

try {
  if (process.argv.includes("--help")) {
    console.log("Usage: node scripts/gfx-add.mts (--note N | --at u,v) --kind KIND [--ground <m>] [--dry-run]\n" +
      "--ground <m>  use this height instead of measuring\n--fields KIND  list fields and defaults");
    process.exit(0);
  }
  const request = parseArgs(process.argv.slice(2));
  if (request.fields !== undefined || (!request.pieces.length && !request.set.length)) {
    await run(request);
  } else {
    await runWithLock(request);
  }
} catch (error) {
  console.error(message(error));
  process.exitCode = 1;
}
