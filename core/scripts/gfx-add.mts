// Run from the project folder: node scripts/gfx-add.mts --fields arrow
import { execFileSync, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import {
  closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  anchorOf, applySet, boardMount, chooseDesign, engineRefusal, flagRefusal, insertEntries, paintGroundWarning, paintLane, parseArgs, pieceName, preconditionWarnings, readNotes, setValueProblem,
  alongWalk, capturedAtStart, laneLevelCut, groundAgreement, groundQuality, groundStop, hangReach, HANG_WITHIN, lastHeading, nextTurnTarget, SENTINEL, denseLayers, profileBins, signHang, sentinelHint, STANDS_AT_PIN, walkPath,
  endOnWall, readSpan, readWallFit, rebuildInput, spanArgs, spanRefusal, wallArgs, wallInputs, wallPoint, wallWarnings,
  SPAN_HELD, type AddRequest, type Note, type PaintGrid, type Piece,
} from "../src/gfxAdd.ts";
import { copyLogo } from "../src/gfxAddLogo.ts";
import { pythonAdvice, pythonFor, type PythonChoice } from "../src/gfxAddPython.ts";
import { designOf, withoutFormations } from "../src/gfxDesign.ts";
import { buildTiles, coverage, formatReport, hasWords, nearCameraWarning, onGround, summarizeChecks, doneTileFrame, uncoveredAt, seeThroughNote, wallLine, type CheckLine, type CoverReport, type TilePiece } from "../src/gfxAddReport.ts";
import type { FestoonItem, GfxConfig, GfxItem, P3, PaintItem, RouteItem, WallFit } from "../src/gfxPlan.ts";
import { entrySource, noHangAt, RECIPES, SHARED_FIELDS, type Recipe, type RecipeInput, type SpanFit, type UV } from "../src/kinds/recipes.ts";
import type { Measurement } from "../src/gfxAddPlacement.ts";
import { readPlace } from "../src/place.ts";
import { treatmentsFor } from "../src/themes.ts";

const itemsFile = "src/gfxItems.ts";
const savedFile = "tools/out/gfx/pieces.json";
type SavedPieces = Record<string, RecipeInput & Pick<CheckLine, "focusTiming">>;
const projectionFile = "tools/out/gfx_projection.json";
const coverFile = "tools/out/gfx_cover.json";
const placementFile = "tools/out/gfx_placement.json";
const outlineFile = "tools/out/gfx/placement.json";
const tilesFile = "tools/out/gfx/tiles.json"; // the contact sheet's tiles, for tools/gfxstills.py
const probeFile = "tools/out/gfx/reading-probe.json"; // one piece before it is written, for gfxcover --projection
const probeCoverFile = "tools/out/gfx/reading-cover.json";
const estimate = "estimate: about 30k tokens per piece with a note; without a note expect about 45k (finding the spot); a new design is far more";
type Say = (text: string, warning?: boolean) => void;
const read = (file: string) => readFileSync(file, "utf8");
const json = (file: string) => JSON.parse(read(file).replace(/^\uFEFF/, ""));
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

function recipeFor(kind: string): Recipe {
  const refusal = engineRefusal("", kind, undefined, false);
  if (refusal) throw new Error(refusal);
  return RECIPES[kind as keyof typeof RECIPES];
}
// A board, a screen or a lantern is on a wall or hung: it needs a note on the wall only when it goes there (inputFor decides when
// `--mount` is not given).
const mounted = (kind: string) => kind === "board" || kind === "screen" || kind === "lantern";
const onWall = (piece: Piece) => recipeFor(piece.kind).measures.includes("wall") && (!mounted(piece.kind) || piece.mount === "wall");

function checkEngine(engine: string, kind: string, design: string | undefined, fit: boolean) {
  const refusal = engineRefusal(engine, kind, design, fit);
  if (refusal) throw new Error(refusal);
}

function pinned(notes: Note[], id: number) {
  const result = anchorOf(notes, id);
  if ("ask" in result) throw new Error(result.ask);
  return result;
}

let python: PythonChoice = { exe: "python", from: "the PATH" }; // run() sets it once

// Before any measuring or writing: the tools need numpy, scipy and Pillow, which the skill's setup puts only in its venv.
function checkPython() {
  try {
    execFileSync(python.exe, ["-I", "-c", "import numpy, scipy, PIL"], { stdio: "ignore" });
  } catch (error) {
    // A spawn error has a code and no exit status: the interpreter never started.
    const { code, status } = error as { code?: string; status?: number | null };
    const reason = code === "ENOENT" ? "was not found"
      : code && status == null ? `could not be run (${code})` : "cannot import numpy, scipy and Pillow";
    throw new Error(`Python ${python.exe} (from ${python.from}) ${reason}. ${pythonAdvice(python, process.platform)}`);
  }
}

/**
 * A Python tool's stdout; one that fails says why on the last line of its stderr. With `said`, the lines a tool that
 * succeeds starts with its own name (`wallat: ...`: its warnings) go into `said`, once each: execFileSync drops a piped
 * stderr on success, so it is written to a file instead.
 */
function pythonTool(tool: string, args: string[], said?: Set<string>) {
  const dir = said && mkdtempSync(join(tmpdir(), "gfx-add-"));
  const file = dir && join(dir, "stderr.txt");
  const fd = file ? openSync(file, "w") : undefined;
  const stderr = () => file ? read(file) : "";
  try {
    const out = execFileSync(python.exe, ["-I", `tools/${tool}.py`, ...args],
      { encoding: "utf8", stdio: ["ignore", "pipe", fd ?? "pipe"] });
    for (const line of stderr().split(/\r?\n/)) if (line.startsWith(`${tool}: `)) said!.add(line.trim());
    return out;
  } catch (error) {
    const detail = (stderr() || (error as { stderr?: string | null }).stderr)?.trim().split(/\r?\n/).at(-1);
    throw new Error(detail || message(error));
  } finally {
    if (fd !== undefined) closeSync(fd);
    if (dir) rmSync(dir, { recursive: true, force: true });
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
  return { path, travel, passes, frameAt, hFov: motion.FRAME_HFOV,
    /**
     * How near the walk comes to `p` horizontally from time t on, from the frame resolveGfx starts a wake's search at,
     * to the mm and never nearer; undefined when the film ends first.
     */
    nearest(p: UV, t: number) {
      const after = path.slice(Math.max(0, Math.ceil(t * motion.FPS - 1e-9)));
      return after.length ? Math.ceil(Math.min(...after.map(q => Math.hypot(q.u - p.u, q.v - p.v))) * 1000) / 1000 : undefined;
    },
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

function clearancePoints(anchor: UV, heading: UV) {
  return [0, 0.25, -0.25].flatMap(d => [String(anchor.u - d * heading.v), String(anchor.v + d * heading.u)]);
}

function nearbyHangHint(anchor: UV, heading: UV, fixedGround?: number) {
  const args = [...clearancePoints(anchor, heading), "--nearby", String(HANG_WITHIN)];
  if (fixedGround !== undefined) {
    args.push("--ground", String(fixedGround));
    if (fixedGround > 1) args.push("--above", String(fixedGround + 2.5));
  }
  try {
    const at = JSON.parse(pythonTool("vclear", args));
    if (!at) return "";
    if (![at.u, at.v, at.y].every(Number.isFinite)) throw new Error("expected a measured point");
    const du = at.u - anchor.u, dv = at.v - anchor.v;
    const direction = ([[du, "U"], [dv, "V"]] as const).filter(([delta]) => Math.abs(delta) >= 0.001)
      .map(([delta, axis]) => `${delta > 0 ? "+" : "-"}${Math.abs(delta).toFixed(2)} m in ${axis}`).join(", ");
    return `. Nearest measured spot under a ceiling or beam: (${at.u.toFixed(3)}, ${at.v.toFixed(3)}), ${Math.hypot(du, dv).toFixed(2)} m away (${direction}), underside at y=${at.y.toFixed(2)} m`;
  } catch (error) {
    return `. Nearby ceiling search unavailable: ${message(error)}`;
  }
}

function clearance(anchor: UV, heading: UV, above?: number) {
  const args = clearancePoints(anchor, heading);
  if (above !== undefined) args.push("--above", String(above));
  args.push("--profile"); // the whole opacity-by-height profile: the line for people stops at 400 characters
  const out = pythonTool("vclear", args).split(/\r?\n/);
  const starts = out.flatMap((line, i) => line.startsWith("UV (") ? [i] : []);
  if (starts.length !== 3) throw new Error("Expected three vclear measurements.");
  return starts.map((start, k) => {
    const line = out[start];
    const match = /; ground ([+-](?:\d+\.\d+|nan)) m; /.exec(line);
    if (!match) throw new Error(line);
    const ground = Number(match[1]);
    const under = /; underside overhead (\d+\.\d+) m;/.exec(line);
    // The lines after a point's own: the heights with splats above 2 m for people, then all of them for us.
    const own = out.slice(start + 1, starts[k + 1] ?? out.length);
    const bins = own.map(profileBins).find(Boolean);
    const human = own.find(l => l.includes("opacity by height"));
    // Dense against what is overhead, not the floor (on an upper level the profile from 2 m holds the floor itself).
    const layers = !under ? undefined : bins ? denseLayers(bins.filter(([h]) => !(h <= ground + 1))) : human ? denseLayers(human) : undefined;
    return { ground, underside: under ? Number(under[1]) : NaN, layers };
  });
}

function measureGround(piece: Piece, name: string, anchor: UV, heading: UV, walk: Walk, frame: number, say: Say,
    point?: P3 | null, design?: string, hasPost?: boolean): { ground: number; underside?: number; fallback?: number; groundUnmeasured?: boolean } {
  const hangs = recipeFor(piece.kind).measures.includes("underside"); // a dimension's top, a sign's hangTo
  if (piece.ground !== undefined && !hangs) return { ground: piece.ground };
  let samples = clearance(anchor, heading);
  const fallback = piece.ground === undefined && samples.some(p => Number.isNaN(p.ground)) ? walk.floor(frame) : undefined;
  const grounds = samples.map(p => Number.isNaN(p.ground) ? fallback ?? NaN : p.ground);
  const result = groundAgreement(grounds);
  const unpostedLabel = piece.kind === "label" && !hasPost && piece.post !== true && (design ?? piece.design) !== "placard";
  if (piece.ground === undefined) {
    // A piece standing at its pin is measured near the pin's own height: stray splats under stairs agree with each other.
    const pin = fallback === undefined && STANDS_AT_PIN.has(piece.kind) ? point?.y : undefined;
    const stop = groundStop(grounds, () => walk.floor(frame), frame, pin);
    if (stop) {
      if (unpostedLabel) {
        const floor = walk.floor(frame);
        say(`${name}  ground uneven round the note (${grounds.map(g => g.toFixed(2)).join(", ")} m); label has no post, using the walk floor at frame ${frame}: ${floor.toFixed(3)} m.`);
        return { ground: floor, groundUnmeasured: true };
      }
      throw new Error(stop);
    }
    if (fallback !== undefined) {
      say(`${name}  vclear ground +nan; using the walk floor at frame ${frame}: ${fallback.toFixed(3)} m.`);
      if (unpostedLabel) return { ground: result.ground, groundUnmeasured: true };
    } else say(`${name}  ground ${result.ground.toFixed(3)} m, three points within ${(result.spread * 1000).toFixed(0)} mm.`);
  }
  const ground = piece.ground ?? result.ground;
  let underside: number | undefined;
  if (hangs) {
    // On an upper level the default overhead search can find the floor itself.
    if (ground > 1) samples = clearance(anchor, heading, ground + 2.5);
    if (piece.kind === "sign" || mounted(piece.kind)) {
      // A sign, a board or a screen hangs from the click if it is overhead, else the lowest dense layer; with nothing overhead its recipe stops.
      underside = signHang(ground, point, samples);
      const reach = underside === undefined ? undefined : hangReach(ground, point, underside);
      if (piece.kind === "sign" && reach && !reach.ok) { // more than 6 m up: too high to hang from (boardMount decides a board's)
        say(`${name}  ${reach.why}.`);
        underside = undefined;
      }
      if (underside !== undefined) say(`${name}  hangs from ${underside.toFixed(2)} m${point && underside === point.y ? " (the clicked point)" : ""}.`);
    } else {
      const top = groundAgreement(samples.map(p => p.underside));
      if (!top.ok || !(top.ground > ground)) throw new Error("No agreeing measured underside above the ground at the three points.");
      underside = top.ground;
      say(`${name}  underside ${underside.toFixed(2)} m.`);
    }
  }
  return { ground, underside, fallback };
}

// A piece on a wall stands on the floor wallat measured in front of the wall (it refuses a wall with none).
function wallGround(piece: Piece, wall: WallFit): { ground: number; underside?: number; fallback?: number; groundUnmeasured?: boolean } {
  return { ground: piece.ground ?? wall.ground };
}

type Line = { from: UV; to: UV };
const groundFile = (name: string) => `src/generated/paint_${name}.json`;

function measureRoadSurface(name: string, line: Line, lane: number, center: number | undefined, say: Say,
    fallback?: number, probe = false, alongGround?: number) {
  const path = groundFile(name);
  const original = existsSync(path) ? read(path) : undefined;
  const { from } = line;
  let to = line.to, cut: string | undefined;
  const reruns: string[] = [];
  try {
    for (let attempt = 0; ;) {
      const half = Math.max(lane / 2 + 0.05, lane / 2 + 0.30 - 0.05 * attempt);
      const args = [`${from.u},${from.v}`, `${to.u},${to.v}`, "--name", name, "--half", String(+half.toFixed(5))];
      if (probe) args.push("--pad", "0", "--no-detect");
      if (attempt || center !== undefined) {
        const tight = attempt > 0 || fallback !== undefined;
        const lo = (center ?? 0) - (tight ? 0.06 : 0.45), hi = (center ?? 0) + (tight ? 0.08 : 0.45);
        const slab = `${+lo.toFixed(5)},${+hi.toFixed(5)}`;
        args.push("--slab", slab);
        if (attempt) reruns.push(`--half ${half.toFixed(2)} --slab ${slab}`);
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
      if (!cut && attempt === 0 && alongGround !== undefined) {
        const level = laneLevelCut(grid, alongGround);
        if (level) {
          const { change, stop } = level;
          cut = `the floor changes level after ${change.toFixed(2)} m; the lane stops at ${stop.toFixed(2)} m`;
          if (stop < 1 - 0.0001) throw new Error(`${cut} (under 1 m)`);
          const ratio = stop / Math.hypot(to.u - from.u, to.v - from.v);
          to = { u: from.u + (to.u - from.u) * ratio, v: from.v + (to.v - from.v) * ratio };
          continue;
        }
      }
      const { coverage, uncaptured, outlierCells } = groundQuality(grid, lane);
      if (!cut && outlierCells && attempt < 3) { attempt++; continue; }
      const spans = uncaptured.map(([lo, hi]) => `${lo.toFixed(2)}-${hi.toFixed(2)} m`).join(", ");
      const summary = coverage === null ? "coverage unknown (no capture data)" : `${(coverage * 100).toFixed(1)}% captured`;
      const retry = reruns.length ? ` (roadsurface reruns: ${reruns.join(" -> ")})` : "";
      const quality = `${name}  ${summary}, ${outlierCells} outlier cells${spans ? "; uncaptured along " + spans : ""}${retry}.`;
      const warn = outlierCells > 0 || (coverage !== null && coverage < 0.75);
      say(quality + (warn ? " Consider a shorter or moved piece." : ""), warn);
      // roadsurface's own warnings (a low-confidence hole cut from the lettering, a slab edge) are the piece's, with the
      // width and slab it ran with so that a rerun by hand (--hole, --no-detect) can match them.
      const ran = ["--half", "--slab"].flatMap(flag => args.includes(flag) ? [`${flag} ${args[args.indexOf(flag) + 1]}`] : []).join(" ");
      for (const line of output.split(/\r?\n/)) {
        const warning = /^\s*WARNING:\s*(.+)$/.exec(line);
        if (warning) say(`${name}  roadsurface: ${warning[1].trim()} (gfx-add ran it with ${ran})`, true);
      }
      return { source, to, cut };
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
    endNote: notes.find(n => n.id === piece.toNote),
    target: pin(piece.targetNote, piece.target),
    to: pin(piece.toNote, piece.to),
    source: piece.sourceNote === undefined ? undefined : (pinned(notes, piece.sourceNote), notes.find(n => n.id === piece.sourceNote)!.point!),
  };
}
type Placement = ReturnType<typeof placementFor>;

function pieceDirection(piece: Piece, placement: Placement, usesLine: boolean, walk: Walk, remaining: UV[], t: number,
    frame: number, say: Say) {
  const { anchor } = placement;
  if (piece.targetNote !== undefined && piece.target) throw new Error("Choose one of --target and --target-note.");
  let target = placement.target;
  if (!target && piece.kind === "arrow") {
    const future = walk.passes.filter(p => p.passedAt > t && Number.isFinite(p.passedAt))
      .map(p => ({ ...p, frame: walk.frameAt(p.passedAt) - frame }));
    const turn = nextTurnTarget(remaining, anchor, future);
    if (turn === "nextTurn") return {};
    target = turn;
    if (!turn) {
      const heading = lastHeading(walk.travel);
      target = { u: anchor.u + 3 * heading.u, v: anchor.v + 3 * heading.v };
      say("No waypoint at least 2 m ahead; aiming 3 m along the last heading.");
    }
  }
  if (!usesLine) return target ? { target } : {};
  if ([piece.to, piece.toNote, piece.alongWalk].filter(x => x !== undefined).length !== 1) {
    throw new Error("Choose one endpoint with --to u,v, --to-note N or --along-walk L.");
  }
  let to = placement.to;
  if (piece.alongWalk !== undefined) {
    const result = alongWalk(remaining, anchor, piece.alongWalk, walk.travel);
    to = result.to;
    return { line: { from: anchor, to }, walkNote: result.note, stray: result.stray };
  }
  return { line: { from: anchor, to: to! } };
}

type Extras = Record<string, string[]>;
type Projection = { fps: number; frames: number; items: {
  name: string; kind: string; f0: number; done: number; f1: number; groundAreaPx?: number; inFrame: number[];
  caps?: number[]; blurPx?: number[];
}[] };

async function renderStills(pieces: TilePiece[], extras: Extras, placed: boolean): Promise<string> {
  const tiles = buildTiles(pieces, existsSync("tools/out/gfx/light-checked.json"));
  // In a file, not on the command line: a dozen ground pieces in view of each other pass Windows' 32,767 characters.
  mkdirSync("tools/out/gfx", { recursive: true });
  writeFileSync(tilesFile, JSON.stringify(tiles));
  const child = spawn(python.exe, ["-I", "tools/gfxstills.py", "--tiles-file", tilesFile,
    "--out", "tools/out/gfx/sheet.jpg", ...(placed ? ["--placement", outlineFile] : [])], { stdio: ["ignore", "pipe", "inherit"] });
  const labels = new Map(tiles.map(t => [t.label, t]));
  const light: string[] = [];
  const visible = new Map<string, string>();
  let sheet = "";
  const output = createInterface({ input: child.stdout });
  output.on("line", line => {
    const changed = /^changed (.+) (\d+) px$/.exec(line);
    const warning = /^warning: (\S+) may not read /.exec(line);
    const tile = changed && labels.get(changed[1]);
    if (changed && tile?.check === "ground") visible.set(tile.piece, `visible: ${changed[2]} px in its footprint`);
    else if (changed && tile?.check === "light") light.push(`project light: ${changed[2]} px changed`);
    else if (changed && tile) extras[tile.piece].push(line);
    else if (line.startsWith("warning: light not checked")) light.push(line.slice("warning: ".length)); // nothing changed: not spent
    else if (warning && visible.has(warning[1])) visible.set(warning[1], visible.get(warning[1]) + "; may not read");
    else if (line.startsWith("sheet ")) sheet = line;
    else console.log(line); // Forward the flushed time estimate before the engine starts.
  });
  await new Promise<void>((ok, fail) => {
    child.once("error", fail);
    child.once("close", code => code === 0 ? ok() : fail(new Error(`gfxstills exited ${code}`)));
  });
  if (!sheet) throw new Error("gfxstills did not report a contact sheet.");
  for (const [name, text] of visible) extras[name].push(text);
  return [sheet, ...light].join("; ");
}

async function finish(cfg: GfxConfig, selected: GfxItem[], extras: Extras, savedForChecks: SavedPieces | undefined, stills: boolean, headings: Extras = {}) {
  const checks = savedForChecks !== undefined;
  if (!selected.length) throw new Error(`No saved pieces in ${savedFile} to render.`);
  let projection: Projection | undefined;
  let exportText = "";
  let placementError: string | undefined;
  let placed = false; // picture data for the placement sheet was written in this run
  const oneLine = (reason: string) => reason.replace(/\s*[\r\n]+\s*/g, " ");
  const notMeasured = (reason: string) => "placement not measured: " + oneLine(reason);
  if (checks) {
    try {
      rmSync(placementFile, { force: true });
      rmSync(outlineFile, { force: true });
      for (const name of existsSync("tools/out/gfx") ? readdirSync("tools/out/gfx") : []) {
        if (/^placement(-\d+)?\.jpg$/.test(name)) rmSync(join("tools/out/gfx", name), { force: true });
      }
    } catch (error) {
      placementError = message(error);
    }
    exportText = execFileSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "scripts/export-gfx.mts"], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    pythonTool("gfxcover", ["--json", coverFile]);
  }
  if (checks || existsSync(projectionFile)) projection = json(projectionFile);
  const cover: CoverReport | undefined = checks || existsSync(coverFile) ? json(coverFile) : undefined;
  const { filmCamFromMotion, resolveGfx } = await import("../src/gfxResolve.ts");
  const { faceOf, settled } = await import("../src/gfxPlan.ts");
  const { arrowPose } = await import("../src/kinds/arrowMotion.ts");
  const { measureFootprint, otherPieceBoxes } = await import("../src/gfxAddFootprint.ts");
  const motion = await import("../src/motion.ts");
  const cam = filmCamFromMotion(motion);
  const inFilm = (f: number) => Math.max(0, Math.min(cam.frames - 1, f));
  const tilePieces: TilePiece[] = [];
  const descriptors = [];
  const all = resolveGfx(cfg, cam).items;
  const byName = new Map(all.map(it => [it.name, it]));
  for (const { name } of selected) {
    const it = byName.get(name)!;
    extras[name] ??= [];
    const measured = projection?.items.find(p => p.name === it.name);
    if (checks && (!measured || ![measured.f0, measured.done, measured.f1].every(Number.isInteger) || measured.kind !== it.kind)) {
      throw new Error(`Missing projection frames for ${it.name}.`);
    }
    const drawTime = settled(it);
    const endTime = it.t0 + drawTime;
    const done = measured?.done ?? (it.kind === "arrow" ? Math.ceil(endTime * cam.fps - 1e-9) : Math.round(endTime * cam.fps));
    const sample = cover?.items.find(p => p.name === it.name && p.kind === it.kind);
    const coverFrame = cover && sample && measured ? coverage(sample, cover.fps, cover.step, measured).frame : undefined;
    // The done tile (and its self-lit pair) shows the piece once it is finished, in frame (from its front) and, when the
    // cover was tested, with nothing in the scan in front of it — at its sharpest frame when blur is measured.
    const clear = cover && sample ? uncoveredAt(sample, cover.fps, cover.step) : undefined;
    const shown = measured && Array.isArray(measured.inFrame)
      ? doneTileFrame(measured.inFrame, done, measured.f1, clear, measured.caps, measured.blurPx) : done;
    const piece: TilePiece = { name: it.name, done: inFilm(shown), draws: inFilm(Math.round((it.t0 + drawTime / 2) * cam.fps)),
      cover: coverFrame === undefined ? undefined : inFilm(coverFrame), selfLit: recipeFor(it.kind).selfLit(it.design) };
    // One table (gfxAddReport's) says which kinds lie on the ground and which show words.
    if (onGround(it)) {
      const end = measured?.f1 ?? Math.min(cam.frames, Math.round((it.until ?? Infinity) * cam.fps));
      const footprint = measureFootprint(it, cam, done, end);
      if (footprint.frame !== undefined) {
        if (stills) piece.footprint = { frame: footprint.frame, box: footprint.box, poly: footprint.poly,
          exclude: otherPieceBoxes(all, name, footprint.frame, cam, motion) };
      } else extras[name].push("The piece never finishes in the film.");
      if (measured) measured.groundAreaPx = footprint.area;
    } else if (checks && measured) { // every upright piece: how near the walk passes it
      const pose = it.kind === "arrow" ? arrowPose(it, motion) : undefined;
      const center = it.kind !== "arrow" ? faceOf(it).center : undefined;
      const warning = nearCameraWarning(Math.max(0, measured.f0), Math.min(cam.frames, measured.f1), cam.fps,
        f => cam.pose(f).pos, f => center ?? pose!(f / cam.fps).position.toArray());
      if (warning) extras[name].push(warning);
    }
    tilePieces.push(piece);
    descriptors.push({ name: it.name, kind: it.kind, hasText: hasWords(it) });
    const seeThroughLetters = designOf(it).seeThroughLetters;
    if (!checks && seeThroughLetters && hasWords(it)) extras[name].push(seeThroughNote(seeThroughLetters));
    if (!checks && (!sample || !measured) && !onGround(it)) extras[it.name].push("No saved reading window for this piece.");
  }
  const lines = checks && projection && cover ? summarizeChecks(projection, exportText, cover, descriptors, (name, t0, until) => {
    const original = cfg.items.find(it => it.name === name)!;
    try {
      return resolveGfx({ ...cfg, items: [{ ...original, t0, until }] }, cam).items[0].t0;
    } catch {
      return undefined; // The wake may never trigger in the proposed window.
    }
  }) : [];
  if (lines.some(l => l.warnings.some(w => w.startsWith("FAIL")))) process.exitCode = 1;
  // A bad contact or outline affects only its own piece.
  if (!placementError && projection && cover && existsSync(placementFile)) {
    try {
      const data: { items: (Measurement | { name: string; error: string })[]; error?: string } = json(placementFile);
      if (!data.items && data.error !== undefined) throw new Error(data.error);
      const { placementLines, pieceOutline } = await import("../src/gfxAddPlacement.ts");
      const { frameInputs, PHONE } = await import("../src/track.ts");
      const phone = { ...PHONE, hFov: cam.hFov };
      const additions = new Map<string, string[]>();
      const pictures = [];
      for (const tile of tilePieces) {
        const { name } = tile;
        const measurement = data.items.find(m => m.name === name);
        if (!measurement) continue;
        try {
          if ("error" in measurement) throw new Error(measurement.error);
          const projected = projection.items.find(p => p.name === name) as
            (Projection["items"][number] & { endCaps?: number[]; endBlurPx?: number[] }) | undefined;
          const sample = cover.items.find(p => p.name === name);
          const clear = sample && uncoveredAt(sample, cover.fps, cover.step);
          const rows = placementLines(measurement, projected, clear, cover.fps);
          additions.set(name, rows);
          if (!stills) continue;
          try { // a piece that cannot be drawn keeps what was measured
            const frame = tile.footprint?.frame ?? tile.done;
            const inputs = frameInputs(frame, motion, phone);
            let item = byName.get(name)!;
            if (item.kind === "screen" && item.h === undefined && item.design !== "crtStack") {
              const aspect = clipAspect(item.src);
              if (aspect !== undefined) item = { ...item, h: item.w * aspect };
            }
            const caps = projected?.endCaps?.[frame], blur = projected?.endBlurPx?.[frame];
            pictures.push({ ...measurement, name, kind: item.kind, frame,
              endBlurShare: caps && blur !== undefined ? blur / caps : undefined,
              ...pieceOutline(item, inputs, phone, motion) });
          } catch (error) {
            rows.push("not in placement.jpg: " + oneLine(message(error)));
          }
        } catch (error) {
          additions.set(name, [notMeasured(message(error))]);
        }
      }
      if (stills && pictures.length) {
        mkdirSync("tools/out/gfx", { recursive: true });
        replaceFile(outlineFile, JSON.stringify({ size: cam.frameSize, items: pictures }));
        placed = true;
      }
      for (const [name, rows] of additions) extras[name].push(...rows);
    } catch (error) {
      placementError = message(error);
    }
  }
  if (placementError !== undefined) console.log(notMeasured(placementError));
  // The checks print before the stills render (minutes): a stills run that is stopped keeps them. What the stills add
  // follows, then the sheet.
  const printed = new Map(selected.map(it => [it.name, extras[it.name].length]));
  if (lines.length) console.log(formatReport(lines, extras, headings));
  else for (const it of selected) console.log([it.name, ...extras[it.name].map(s => "  " + s)].join("\n"));
  // Remember only the timing pairs actually printed, so an ordinary retime still gets its resize advice.
  if (savedForChecks && lines.some(line => line.focusTiming || savedForChecks[line.name].focusTiming)) {
    for (const { name, focusTiming } of lines) savedForChecks[name].focusTiming = focusTiming;
    replaceFile(savedFile, JSON.stringify(savedForChecks, null, 2) + "\n");
  }
  if (!stills) return;
  const sheet = await renderStills(tilePieces, extras, placed);
  for (const it of selected) for (const added of extras[it.name].slice(printed.get(it.name))) console.log(`${it.name}  ${added}`);
  console.log(sheet);
}

/** The film's graphics, without the figures made of splats: the helper neither adds nor measures those. */
async function projectConfig(): Promise<GfxConfig> {
  try {
    return withoutFormations((await import(pathToFileURL(resolve(itemsFile)).href)).GFX);
  } catch (error) {
    const missing = /(?:generated[\\/])(paint_[\w-]+\.json)/.exec(message(error));
    if (missing && (error as NodeJS.ErrnoException).code === "ERR_MODULE_NOT_FOUND") {
      throw new Error(`Missing ground import src/generated/${missing[1]}. Restore the measured grid or rerun roadsurface.py for this piece.`);
    }
    throw error;
  }
}

/** The project room's handedness (src/gfxPlan.ts loads src/scene.json, which a project has). */
async function roomHand(): Promise<1 | -1> {
  return (await import("../src/gfxPlan.ts")).roomHand();
}

/** A field's value as the recipe builds it without any --set of that field; undefined when it has none. */
function recipeValue(recipe: Recipe, input: RecipeInput, field: string): unknown {
  const { [field]: _, ...set } = input.set ?? {};
  try { return recipe.build({ ...input, set }).item[field]; } catch { return undefined; }
}

function recordedItems(saved: Record<string, RecipeInput>, items: Map<string, GfxItem>) {
  const hand = [...items.keys()].filter(name => !Object.hasOwn(saved, name));
  if (hand.length) console.log(`not in pieces.json: ${hand.join(", ")} (left as is)`);
  return Object.keys(saved).map(name => {
    const it = items.get(name);
    if (!it) throw new Error(`Saved piece ${name} is missing from ${itemsFile}.`);
    return it;
  });
}

/** The second note's clicked point for a piece between two notes: only --to-note names it. */
function endPoint(piece: Piece, placement: Placement) {
  if (piece.toNote === undefined) throw new Error(`${piece.kind} runs between two notes: add --to-note N (the other end), after --note ${piece.note ?? "N"}`);
  if (piece.to || piece.alongWalk !== undefined) throw new Error(`${piece.kind} takes its other end from --to-note only`);
  const point = placement.endNote?.point;
  if (!point) throw new Error(`note ${piece.toNote} has no point on the scan: pin it on the structure the band runs along`);
  return point;
}

/**
 * The walls wallat fits at a band's two notes, when it finds one at both (a pin on a beam's underside has none); what
 * wallat says about them then goes into `said`.
 */
function endWalls(at: P3, end: P3, toward: UV, said: Set<string>): Pick<RecipeInput, "wall" | "endWall"> {
  const lines = new Set<string>();
  const fit = (p: P3) => { try { return readWallFit(pythonTool("wallat", wallArgs(p, toward), lines)); } catch { return undefined; } };
  const wall = fit(at), endWall = wall && fit(end);
  if (!wall || !endWall) return {};
  for (const line of lines) said.add(line);
  return { wall, endWall };
}

/**
 * What a string of lights meets between its ends (tools/spanclear.py). The ground decides its sag, and the sag what it
 * meets, so it is measured again where the first sag was not the one it keeps. An end that holds on nothing stops it.
 */
async function measureString(input: RecipeInput, ends: [string, string]): Promise<RecipeInput> {
  const { FESTOON, festoonDesign, festoonDrop } = await import("../src/kinds/festoonPlan.ts");
  const recipe = recipeFor("festoon"), itemOf = (from: RecipeInput) => recipe.build(from).item as FestoonItem;
  let item = itemOf(input), sag = item.sag!, span: SpanFit | undefined;
  for (let round = 0; round < 2; round++) {
    const design = festoonDesign(item);
    span = readSpan(pythonTool("spanclear", spanArgs(item.from, item.to, sag, festoonDrop(design) - FESTOON[design].radius)));
    const refusal = spanRefusal(span, ends);
    if (refusal) throw new Error(refusal);
    item = itemOf({ ...input, span });
    if (Math.abs(item.sag! - sag) < 0.005) break;
    sag = item.sag!;
  }
  return { ...input, span };
}

/** The underside overhead at the middle of a band, searched from its height up; undefined (said) where nothing is found within reach. */
function midspanUnderside(name: string, a: P3, b: P3, say: Say): number | undefined {
  const y = (a.y + b.y) / 2;
  const du = b.u - a.u, dv = b.v - a.v, length = Math.hypot(du, dv);
  if (!(length > 0)) return undefined;
  const middle = { u: (a.u + b.u) / 2, v: (a.v + b.v) / 2 };
  const samples = clearance(middle, { u: du / length, v: dv / length }, y);
  const top = groundAgreement(samples.map(p => p.underside));
  if (samples.every(p => Number.isNaN(p.underside))) { say(`${name}  nothing overhead at the middle of the band.`); return undefined; }
  if (!top.ok) { say(`${name}  the three overhead readings at the middle differ by ${(top.spread * 1000).toFixed(0)} mm (limit 30 mm): no rods.`, true); return undefined; }
  say(`${name}  underside ${top.ground.toFixed(2)} m at the middle of the band.`);
  return top.ground;
}

async function inputFor(piece: Piece, name: string, design: string | undefined, placement: Placement, walk: Walk, say: Say, placementNote: Say,
    edits: { field: string; value: unknown }[] = []) {
  const { anchor, t, note } = placement;
  const t0 = piece.t0 ?? t;
  const frame = note ? Math.max(0, Math.min(walk.path.length - 1, Math.round(note.frame))) : walk.frameAt(t0);
  const faceToward = note?.where ?? walk.path[frame];
  const remaining = walk.travel.slice(Math.min(frame, walk.travel.length - 1));
  const recipe = recipeFor(piece.kind);
  const pathHeading = (): UV => {
    if (remaining.some(p => p.u !== remaining[0].u || p.v !== remaining[0].v)) {
      const back = lastHeading([...remaining].reverse());
      return { u: -back.u, v: -back.v };
    }
    return lastHeading(walk.travel);
  };
  // What wallat says on stderr about the walls this piece is measured on (a retry within 0.25 m, something in front of
  // or behind the wall, its own splats off the plane): the piece's warnings, once each.
  const wallSaid = new Set<string>();
  const wallat = (args: string[]) => pythonTool("wallat", args, wallSaid);
  const sayWallat = () => { for (const line of wallSaid) say(`${name}  ${line}`, true); };
  // A board, a screen or a lantern goes on the wall when wallat accepts the click as one; only when it refuses does it hang (an
  // underside within 6 m above the ground at the click, or a click overhead). --mount decides either way (ruling R15).
  let mount: "wall" | "hang" | undefined;
  let fitted: ReturnType<typeof wallInputs> | undefined;
  let hung: ReturnType<typeof measureGround> | undefined; // a hung piece's ground and underside, measured once
  if (mounted(piece.kind)) {
    let refused: unknown;
    if (piece.mount !== "hang" && note?.point) {
      try { fitted = wallInputs(recipe, note.point, faceToward, wallat); } catch (error) { refused = error; wallSaid.clear(); }
    }
    let overhead: ReturnType<typeof measureGround> | undefined;
    const said: [string, boolean | undefined][] = []; // its lines, said once the piece hangs
    const keep: Say = (text, warning) => { said.push([text, warning]); };
    if (piece.mount === undefined && !fitted) {
      try { overhead = measureGround(piece, name, anchor, pathHeading(), walk, frame, keep, note?.point); } catch { /* none */ }
    } else if (piece.mount === "hang") overhead = measureGround(piece, name, anchor, pathHeading(), walk, frame, keep, note?.point);
    const choice = boardMount(piece.mount, note?.point, overhead?.ground, overhead?.underside, piece.mount === undefined && note?.point ? !!fitted : undefined);
    mount = choice.mount;
    if (mount === "wall" && !fitted && refused) {
      const hint = overhead ? nearbyHangHint(anchor, pathHeading(), piece.ground ?? overhead.fallback) : "";
      throw new Error(`${message(refused)}; it does not hang either: ${choice.why}${hint}`);
    }
    placementNote(`${name}  mount ${mount}: ${choice.why}.`);
    if (mount === "hang" && overhead) {
      hung = overhead;
      for (const [text, warning] of said) placementNote(text, warning);
    }
  }
  // A recipe that measures "wall" gets the wall at the note's point, its normal toward where the walker stands.
  const { at, wall } = fitted ?? wallInputs(mount === "hang" ? { measures: [] } : recipe, note?.point, faceToward, wallat);
  if (piece.kind === "festoon") {
    const end = endPoint(piece, placement);
    if (!at) throw new Error(piece.note === undefined ? "festoon runs between two notes: start it with --note N, not --at" : `note ${piece.note} has no point on the scan: pin it on the structure the string is fixed to`);
    // a plate where the end is on a wall the cable leaves squarely enough, with the pin on the wall's visible front
    const onto = (pin: P3, other: P3) => {
      try { return endOnWall(pin, other, readWallFit(pythonTool("wallat", wallArgs(pin, other)))); } catch { return undefined; }
    };
    const plates = [onto(at, end), onto(end, at)];
    const input: RecipeInput = { name, design, anchor, at: plates[0]?.at ?? at, end: plates[1]?.at ?? end, t0, ground: 0,
      walls: [plates[0]?.normal ?? null, plates[1]?.normal ?? null] };
    return { input, surface: undefined };
  }
  if (recipe.usesEnd) {
    const end = endPoint(piece, placement);
    const ends = at && recipe.measures.includes("ends") ? endWalls(at, end, faceToward, wallSaid) : {};
    sayWallat();
    // The band stays at its pins, even on two faces of a corner (ruling R23: the recipe warns and offers the move), so
    // the underside is measured there.
    const underside = at && recipe.measures.includes("midspan") ? midspanUnderside(name, at, end, say) : undefined;
    // A band between two notes stands on no ground: the recipe takes the two points and the height overhead.
    const input: RecipeInput = { name, design, anchor, at, end, t0, faceToward, ground: piece.ground ?? 0, underside,
      text: piece.text, groundImport: undefined, ...ends };
    return { input, surface: undefined };
  }
  if (wall) placementNote(wallLine(name, wall));
  sayWallat();
  // On a wall the clicked point is not on the floor: the ground comes from the wall fit unless the recipe measures it.
  const groundFromWall = wall && !recipe.measures.includes("ground") ? wall : undefined;
  let heading: UV = { u: 1, v: 0 };
  if (!groundFromWall && (piece.ground === undefined || recipe.measures.includes("underside"))) heading = pathHeading();
  const setDesign = edits.filter(e => e.field === "design").at(-1)?.value;
  const setPost = edits.some(e => e.field === "post" && e.value !== undefined && e.value !== false);
  const effectiveDesign = typeof setDesign === "string" ? setDesign : design;
  const { ground, underside, fallback, groundUnmeasured } = groundFromWall
    ? wallGround(piece, groundFromWall)
    : hung ?? measureGround(piece, name, anchor, heading, walk, frame, placementNote, note?.point, effectiveDesign, setPost);
  if (underside === undefined && (piece.kind === "sign" || mount === "hang")) {
    throw new Error(noHangAt(anchor, mount === "hang") + nearbyHangHint(anchor, heading, piece.ground ?? fallback));
  }
  const { walkNote, stray, ...direction } = pieceDirection(piece, placement, recipe.usesLine, walk, remaining, note?.t ?? t0, frame, say);
  // A board writes its 6 m wake only when the walk surely comes that near after t0; otherwise it flips at t0.
  const nearest = piece.kind === "board" ? walk.nearest(anchor, t0) : undefined;
  // Paint turns its words across the strip by the room's handedness; the recipe loads no room of its own.
  const hand = piece.kind === "paint" ? await roomHand() : undefined;
  // The controller checks PlayCanvas's use of ground on the original ribbon.
  const input: RecipeInput = {
    name, design, anchor, at, wall, mount, t0, faceToward, ground, ...(groundUnmeasured && { groundUnmeasured }), underside, ...direction,
    viewer: { u: walk.path[frame].u, v: walk.path[frame].v, hFov: walk.hFov }, text: piece.text, glyphs: piece.glyphs,
    post: piece.post,
    groundImport: recipe.usesLine ? name.replaceAll("-", "_") + "_ground" : undefined,
    ...(placement.source && { source: placement.source }),
    ...(nearest !== undefined && { nearest }), ...(hand !== undefined && { hand }),
  };
  let surface: string | undefined;
  const slabGround = fallback ?? piece.ground;
  const center = slabGround === undefined ? undefined : slabGround - walk.datum(anchor);
  if (input.line) {
    const { paintLayout, routeDefaults } = await import("../src/gfxPlan.ts");
    const item = recipe.build(input).item as PaintItem | RouteItem;
    // Paint's words run across the walk: the lane is the lettering's extent across the strip, not along it.
    const lane = item.kind === "paint" ? paintLane(paintLayout(item), input.line) : routeDefaults(item).lane;
    const measured = measureRoadSurface(name, input.line, lane, center, say, fallback, false,
      piece.alongWalk === undefined ? undefined : ground)!;
    input.line.to = measured.to;
    surface = measured.source;
    if (measured.cut) say(`${name}  Warning - ${measured.cut}`, true); // the piece stays at its pin; the user decides on the rest
    else if (stray !== undefined) say(`${piece.kind}  walk strays ${stray.toFixed(2)} m from the straight line.${walkNote ? " " + walkNote : ""}`);
  } else if (fallback !== undefined) {
    const to = { u: anchor.u + 0.25 * heading.u, v: anchor.v + 0.25 * heading.v };
    measureRoadSurface(name, { from: anchor, to }, 0.5, center, say, fallback, true);
  }
  return { input, surface };
}

/** A screen's clip's height over its width, from its folder's manifest.json (undefined while there is none). */
function clipAspect(src: unknown): number | undefined {
  const file = `public/screens/${src}/manifest.json`;
  if (typeof src !== "string" || !/^[\w-]+$/.test(src) || !existsSync(file)) return undefined;
  const { w, h } = json(file);
  return Number.isFinite(h / w) && h > 0 && w > 0 ? h / w : undefined;
}

/**
 * A screen's clip: the user's footage or picture (--src) extracted by tools/screenframes.py at the film's frame rate
 * into public/screens/<piece>/ (git-ignored: never committed). A dry run only reads its size.
 */
async function screenClip(piece: Piece, name: string, dryRun: boolean, say: Say): Promise<Pick<RecipeInput, "src" | "aspect">> {
  if (!piece.src) throw new Error(`${name} needs --src <clip or image>: the user's own footage or picture`);
  const clip = resolve(piece.src);
  if (!existsSync(clip)) throw new Error(`--src ${piece.src}: no such file`);
  const { FPS } = await import("../src/motion.ts");
  if (dryRun) {
    const { w, h } = JSON.parse(pythonTool("screenframes", [clip, "--probe"]).trim().split(/\r?\n/).at(-1)!);
    say(`${name}  clip ${w}x${h}; a dry run extracts nothing (the run writes public/screens/${name}/ at ${FPS} fps).`);
    return { src: name, aspect: h / w };
  }
  const output = pythonTool("screenframes", [clip, "--name", name, "--fps", String(FPS)]);
  for (const line of output.trim().split(/\r?\n/)) say(`${name}  ${line}`);
  const aspect = clipAspect(name);
  if (aspect === undefined) throw new Error(`tools/screenframes.py wrote no public/screens/${name}/manifest.json`);
  return { src: name, aspect };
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

async function projectFilm() {
  const { filmCamFromMotion, resolveGfx } = await import("../src/gfxResolve.ts");
  const { readingDistance, readingProbe } = await import("../src/gfxReading.ts");
  const camera = filmCamFromMotion(await import("../src/motion.ts"));
  return { camera, readingDistance, readingProbe, validate: (cfg: GfxConfig) => resolveGfx(cfg, camera) };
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
  // Every measurement is in the first place; gfxcover would refuse only after the pieces were written.
  const scene = existsSync("src/scene.json") ? json("src/scene.json") : {};
  if (Array.isArray(scene.places) && scene.places.length) {
    throw new Error("graphics inside the scan are for a film of one capture: this film has several places");
  }
  const readText = (file: string) => { try { return read(file); } catch { return undefined; } };
  python = pythonFor(request.python, process.env, process.platform, readText, existsSync, homedir());
  if (request.stillsOnly && !request.set.length) {
    if (request.dryRun) { console.log(estimate); return; }
    const saved = existsSync(savedFile) ? json(savedFile) : {};
    const cfg = await projectConfig();
    const items = recordedItems(saved, new Map(cfg.items.map(it => [it.name, it])));
    checkPython();
    await finish(cfg, items, {}, saved, true);
    return;
  }
  const source = read(itemsFile);
  if (!source.split(/\r?\n/).some(line => line.trim() === SENTINEL)) throw new Error(sentinelHint);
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
  const GFX = await projectConfig();
  const projectItems = new Map(GFX.items.map(it => [it.name, it]));
  const { treatments } = treatmentsFor(GFX.theme);
  let updated = source;
  const saved: SavedPieces = existsSync(savedFile) ? json(savedFile) : {};
  let notes: Note[] | undefined;
  const projectNotes = () => notes ??= existsSync("review/notes.json") ? readNotes(json("review/notes.json")) : [];
  const completed = new Map<string, GfxItem>();
  const firstPassReports = new Map<string, () => void>();
  const extras: Extras = {};
  const headings: Extras = {};
  const reportFor = (name: string, group = extras): Say => (text, warning) => {
    if (request.dryRun) (warning ? console.warn : console.log)(text);
    else (group[name] ??= []).push(text.startsWith(name + "  ") ? text.slice(name.length + 2) : text);
  };
  const surfaces = new Map<string, string>();
  let walk: Walk | undefined;
  let film: Awaited<ReturnType<typeof projectFilm>> | undefined;

  /**
   * How far a piece's lettering is read from, measured on the walk before its entry is written: the farthest the camera
   * is while the built piece is finished, wholly in frame from its front and clear of the scan (src/gfxReading.ts; the
   * scan's cover is tools/gfxcover.py's, the check's "covered while read"), where the check judges its capitals.
   * Sized from that, the piece grows and may be whole in fewer frames, so it is measured again until the distance
   * stops growing (three rounds at most). Without such a moment the note's camera sizes it.
   */
  async function withReading(recipe: Recipe, input: RecipeInput, fixed?: GfxItem): Promise<RecipeInput> {
    film ??= await projectFilm();
    const { camera, readingDistance, readingProbe, validate } = film;
    const lens = { hFov: input.viewer?.hFov ?? camera.hFov, width: camera.frameSize[0] };
    const viewer = input.viewer && { u: input.viewer.u, v: input.viewer.v, ...lens };
    const say = reportFor(input.name, headings);
    let read: number | undefined, frame = 0, untested: string | undefined;
    for (let round = 0; round < (fixed ? 1 : 3); round++) {
      let seen: ReturnType<typeof readingDistance>;
      let resolved: Parameters<typeof readingDistance>[0];
      try {
        const item = fixed ?? recipe.build({ ...input, viewer: viewer && { ...viewer, read } }).item as GfxItem;
        resolved = validate({ ...GFX, items: [item] }).items[0] as typeof resolved;
      } catch { break; } // the build reports its own error
      let clear: ((f: number) => boolean) | undefined;
      try {
        mkdirSync("tools/out/gfx", { recursive: true });
        writeFileSync(probeFile, JSON.stringify(readingProbe(resolved, camera)));
        pythonTool("gfxcover", ["--projection", probeFile, "--json", probeCoverFile]);
        const probed: CoverReport = json(probeCoverFile);
        clear = uncoveredAt(probed.items[0], probed.fps, probed.step);
      } catch (error) { untested = message(error); } // sized from the frustum alone, and said so
      seen = readingDistance(resolved, camera, clear);
      if (!seen || (read !== undefined && seen.distance <= read + 1e-6)) break;
      ({ distance: read, frame } = seen);
    }
    if (untested !== undefined) say(`${input.name}  Warning - the scan's cover was not tested for its reading moment: ${untested}`, true);
    if (read === undefined) {
      if (!viewer) {
        say(`${input.name}  no clear reading moment or saved note camera for a size comparison.`);
        return input;
      }
      say(`${input.name}  never seen finished, whole and clear of the scan on the walk: using the note's camera for the reading distance.`);
      return { ...input, viewer };
    }
    say(`${input.name}  reading distance ${read.toFixed(1)} m, the farthest it is seen finished and whole${untested === undefined ? " with nothing in front" : ""} (${(frame / camera.fps).toFixed(2)} s).`);
    const at = viewer ?? walkPath([camera.pose(frame)], 0)[0];
    return { ...input, viewer: { ...at, ...lens, read: Math.ceil(read * 1000) / 1000 } }; // to the mm, never nearer
  }

  async function build(kind: string, input: RecipeInput, surface?: string) {
    const recipe = recipeFor(kind);
    // A screen's height follows its clip: read again when --set names another folder (or none was read yet).
    if (kind === "screen" && (typeof input.set?.src === "string" || input.aspect === undefined)) {
      const aspect = clipAspect(input.set?.src ?? input.src);
      if (aspect !== undefined) input = { ...input, aspect };
    }
    // A timing-only edit uses the geometry that the check projected. Re-sizing the letters for the new
    // reading distance would change both the proposed window and the coverage of the piece.
    const edits = request.set.filter(edit => edit.name === input.name);
    const existing = input.rebuild && edits.length && edits.every(edit => ["t0", "until", "wake"].includes(edit.field))
      ? completed.get(input.name) ?? projectItems.get(input.name) : undefined;
    const times = Object.fromEntries(edits.map(edit => [edit.field, edit.value]));
    const retimed = existing ? { ...existing, ...times } as GfxItem : undefined;
    const advice = saved[input.name]?.focusTiming;
    const appliedFocusTiming = !!(retimed && advice && times.t0 === advice.t0 && times.until === advice.until && !("wake" in times));
    if (kind === "festoon" && !retimed) {
      const piece = request.pieces.find(p => p.note !== undefined && pieceName(p.note, p.kind, 0) === input.name);
      input = await measureString(input, piece ? [`note ${piece.note}`, `note ${piece.toNote}`] : ["its first end", "its second end"]);
    }
    const span = kind === "festoon" && (!retimed || completed.has(input.name)) ? input.span : undefined;
    const measured = recipe.reads && (retimed || input.viewer) ? await withReading(recipe, input, retimed) : input;
    if (!retimed) input = measured;
    const built = recipe.build(input);
    if (retimed) {
      built.item = { ...retimed, ...(built.imports.length ? { ground: built.item.ground } : {}) };
    }
    const item = { ...built.item } as GfxItem;
    checkEngine(engine, kind, item.design, !!GFX.fit);
    designOf(item);
    const imports = built.imports.map(({ name, path }) => `import ${name} from "${path}" with { type: "json" };`);
    for (const { path } of built.imports) {
      const file = resolve("src", path);
      const measured = surface ?? surfaces.get(file);
      if (measured === undefined && !existsSync(file)) throw new Error(`Missing ground import ${path}. Rerun roadsurface.py for ${input.name}.`);
      Object.assign(item, { ground: measured === undefined ? json(file) : JSON.parse(measured) });
    }
    film ??= await projectFilm();
    film.validate({ ...GFX, items: [item] });
    const src = entrySource(built);
    const result = insertEntries(updated, [{ name: input.name, src }], imports);
    updated = result.text;
    // What the first write chose for its size is saved with it, so every rebuild keeps it.
    const { rebuild: _rebuild, sized: _sized, ...kept } = input;
    const sized = input.rebuild ? input.sized : recipe.sized?.(built.item, input);
    saved[input.name] = { ...kept, ...(sized && { sized }) };
    if (surface !== undefined) surfaces.set(resolve(groundFile(input.name)), surface);
    completed.set(input.name, item);
    const report = () => {
      if (span) {
        const { held, floor, samples, unmeasured } = span;
        reportFor(input.name, headings)(`${input.name}  ends hold on ${held[0]} and ${held[1]} (${SPAN_HELD} is the least); `
          + (floor === null ? "ground not captured under it." : `highest ground ${floor.toFixed(3)} m (${samples - unmeasured} of ${samples} samples).`));
      }
      if (request.dryRun) console.log([...imports, src].join("\n"));
      const ground = recipe.usesEnd ? "" : ` ground ${input.ground} m`;
      reportFor(input.name, headings)(`${input.name}  anchor (${input.anchor.u}, ${input.anchor.v})${ground}  design ${item.design}  t0 ${item.t0}`);
      // Older entries have no sized record. Compare the new fit to the dimensions of the actual piece.
      const reportInput = retimed ? { ...measured, appliedFocusTiming, sized: input.sized ?? recipe.sized?.(built.item, input) } : input;
      for (const warning of recipe.warn?.(built.item, reportInput) ?? []) reportFor(input.name)(`${input.name}  ${warning}`, true);
    };
    // A new string with --set is built twice to keep the fitted sag. A refused edit leaves the first build in completed.
    if (kind === "festoon" && !input.rebuild && edits.length) {
      firstPassReports.set(input.name, report);
      return;
    }
    report();
    // An edit can make a paint's words wider than the floor measured for them when the note was added (`--set` of cap
    // or lines rebuilds on that grid): say so, with the run that measures it again. The piece stays as built.
    if (item.kind === "paint" && input.line && built.imports.length) {
      const { paintLayout } = await import("../src/gfxPlan.ts");
      const grid = item.ground as unknown as Parameters<typeof paintGroundWarning>[2];
      const warning = paintGroundWarning(input.name, paintLane(paintLayout(item), input.line), grid, python.exe);
      if (warning) reportFor(input.name)(`${input.name}  ${warning}`, true);
    }
    // The piece stays at the pin; the user decides whether to change it.
    if (input.wall && recipe.wallSpan) {
      const { w, top } = recipe.wallSpan(built.item);
      for (const warning of wallWarnings(input.wall, w, top)) reportFor(input.name)(`${input.name}  ${warning}`, true);
    }
  }

  function failed(name: string, error: unknown) {
    console.error([name, ...(headings[name] ?? []), ...(extras[name] ?? []), message(error)].join("  "));
    process.exitCode = 1;
  }
  const prepared: { piece: Piece; name: string; design?: string; placement: Placement }[] = [];
  // An --at piece never takes the name of a saved piece, a project item or another piece in this batch.
  const taken = new Set([...Object.keys(saved), ...projectItems.keys()]);
  for (const piece of request.pieces) {
    const name = pieceName(piece.note, piece.kind, 0, taken);
    taken.add(name);
    try {
      const refusal = flagRefusal(piece); // a flag the kind does not take stops it, as --post and --src always did
      if (refusal) throw new Error(refusal);
      checkEngine(engine, piece.kind, piece.design, !!GFX.fit);
      const choice = chooseDesign(piece.kind, piece.design, place, treatments, engine, !!GFX.fit);
      checkEngine(engine, piece.kind, choice.design, !!GFX.fit);
      if (choice.note) reportFor(name, headings)(choice.note);
      const needsNotes = [piece.note, piece.toNote, piece.targetNote, piece.sourceNote].some(id => id !== undefined);
      // A wall piece needs its note's point on the wall; a board or a screen from a note needs one either way.
      if (onWall(piece) || (mounted(piece.kind) && piece.note !== undefined)) wallPoint(needsNotes ? projectNotes() : [], piece);
      const placement = placementFor(piece, needsNotes ? projectNotes() : []);
      if (piece.at && piece.t0 === undefined) {
        reportFor(name)(`${name}  no --t0: it starts at 0 s, facing where the walker is then; give --t0 <s> to start it later`, true);
      }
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
    const kind = fresh?.piece.kind ?? projectItems.get(name)?.kind ?? name.split("-").pop()!;
    try { checkEngine(engine, kind, design as string | undefined, !!GFX.fit); }
    catch (error) { failed(name, error); }
  }
  if (process.exitCode) return;
  checkPython();

  for (const { piece, name, design, placement } of prepared) {
    try {
      walk ??= await projectWalk();
      const { input, surface } = await inputFor(piece, name, design, placement, walk, reportFor(name), reportFor(name, headings),
        request.set.filter(e => e.name === name));
      if (piece.kind === "screen") Object.assign(input, await screenClip(piece, name, request.dryRun, reportFor(name, headings)));
      if (piece.logo) input.logo = request.dryRun ? name + extname(piece.logo).toLowerCase() : copyLogo(resolve(piece.logo), name);
      await build(piece.kind, input, surface);
    } catch (error) { failed(name, error); }
  }
  for (const name of editedNames) {
    try {
      if (!Object.hasOwn(saved, name)) throw new Error(`No saved input in ${savedFile}`);
      const { focusTiming: _previousAdvice, ...prior } = saved[name];
      let input = prior;
      const kind = completed.get(name)?.kind ?? projectItems.get(name)?.kind ?? name.split("-").pop()!;
      const recipe = recipeFor(kind);
      // A paint saved before gfx-add passed the room's handedness takes it now.
      if (kind === "paint" && input.hand === undefined) input = { ...input, hand: await roomHand() };
      const current = completed.get(name) ?? projectItems.get(name) ?? recipe.build(input).item;
      for (const edit of request.set.filter(edit => edit.name === name)) {
        if (![SHARED_FIELDS, recipe.fields, current].some(fields => Object.hasOwn(fields, edit.field)) && edit.field !== "until") {
          throw new Error(`Unknown ${kind} field "${edit.field}". See --fields ${kind}.`);
        }
        // Of the field's type, as the recipe builds it (an earlier --set of it may be the broken value being fixed).
        const problem = setValueProblem(name, edit.field, recipeValue(recipe, input, edit.field), edit.value);
        if (problem) throw new Error(problem);
        input = applySet(input, edit.field, edit.value);
      }
      await build(kind, rebuildInput(recipe, saved[name], input));
    } catch (error) {
      failed(name, error);
      firstPassReports.get(name)?.();
    }
  }
  if (request.dryRun) {
    console.log(estimate);
    return;
  }
  if (completed.size) {
    save(source, updated, saved, surfaces);
    for (const [name, item] of completed) projectItems.set(name, item);
    const items = request.stillsOnly ? recordedItems(saved, projectItems) : [...completed.values()];
    await finish({ ...GFX, items: [...projectItems.values()] }, items, extras, saved, !request.noStills, headings);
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
    console.log(`Usage: node scripts/gfx-add.mts [options]
--note <N>         start a piece at a pinned note
--at <u,v>         start a piece at room coordinates
--kind <kind>      choose the piece's kind
--design <id>      choose a design
--post             stand a label on a post (a placard always does)
--text <words>     add a line of text (repeatable)
--glyph <name>     add a paint glyph, a neon shape, or a pylon line's arrow: left, right, up or none (repeatable)
--mount <wall|hang> put a board, screen or lantern on the wall or hang it (by default: the wall when the note is on one, else hung from what is overhead within 6 m)
--src <clip or image> a screen's footage: extracted at the film's frame rate into public/screens/<piece>/ (never committed)
--along-walk <m>   follow the walk for this distance
--to <u,v>         end a route or paint strip at room coordinates
--to-note <N>      end a route, paint strip, ticker or festoon at a pinned note
--target <u,v>     aim an arrow at room coordinates
--target-note <N>  aim an arrow at a pinned note
--t0 <s>           set the start time in seconds
--ground <m>       use this height instead of measuring
--fields <kind>    list a kind's fields (defaults where set)
--set <name>.<field>=<value>  rebuild a saved piece with an edit
--dry-run          preview entries and estimate without writing
--no-stills        skip rendering the contact sheet
--stills-only      check recorded pieces and render the sheet
--python <path>    run the Python tools with this interpreter (else PYTHON, else the skill's venv: line, else python)
--help             show these options`);
    process.exit(0);
  }
  const request = parseArgs(process.argv.slice(2));
  if (request.fields !== undefined || (!request.stillsOnly && !request.pieces.length && !request.set.length)) {
    await run(request);
  } else {
    await runWithLock(request);
  }
} catch (error) {
  console.error(message(error));
  process.exitCode = 1;
}
