// Run from the project folder: node scripts/gfx-add.mts --fields arrow
import {
  closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  anchorOf, applySet, chooseDesign, engineRefusal, insertEntries, parseArgs, pieceName, preconditionWarnings, readNotes,
  type AddRequest, type Note, type Piece,
} from "../src/gfxAdd.ts";
import { designOf } from "../src/gfxDesign.ts";
import type { GfxConfig, GfxItem } from "../src/gfxPlan.ts";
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

function measureGround(piece: Piece, name: string) {
  console.log(`${name}  ground and underside (not measured yet)`);
  if (piece.ground === undefined) throw new Error("Give the ground height with --ground <m>.");
  return { ground: piece.ground, ...(piece.kind === "dimension" && { underside: piece.ground + 1 }) };
}

function measureRoadSurface(name: string) {
  console.log(`${name}  road surface (not measured yet)`);
  return name.replaceAll("-", "_") + "_ground";
}

function pieceDirection(piece: Piece, anchor: UV, notes: Note[], usesLine: boolean) {
  console.log(`${piece.kind}  walk direction (not measured yet)`);
  if (piece.targetNote !== undefined && piece.target) throw new Error("Choose one of --target and --target-note.");
  const target = piece.targetNote === undefined ? piece.target : pinned(notes, piece.targetNote).anchor;
  if (!usesLine) return target ? { target } : {};
  if ([piece.to, piece.toNote, piece.alongWalk].filter(x => x !== undefined).length !== 1) {
    throw new Error("Choose one endpoint with --to u,v, --to-note N or --along-walk L.");
  }
  let to = piece.to;
  if (piece.toNote !== undefined) to = pinned(notes, piece.toNote).anchor;
  if (piece.alongWalk !== undefined) {
    if (piece.alongWalk <= 0) throw new Error("--along-walk needs a positive length in meters.");
    to = { u: anchor.u, v: anchor.v + piece.alongWalk };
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

function inputFor(piece: Piece, name: string, design: string | undefined, notes: Note[]): RecipeInput {
  const { anchor, t } = piece.at ? { anchor: piece.at, t: 0 } : pinned(notes, piece.note!);
  // TODO: For --at use the camera's room position at t0 once the helper reads the walk.
  const faceToward = piece.at ? { u: anchor.u, v: anchor.v - 3 } : notes.find(n => n.id === piece.note)?.where;
  const recipe = recipeFor(piece.kind);
  const heights = measureGround(piece, name);
  const groundImport = recipe.usesLine ? measureRoadSurface(name) : undefined;
  return {
    name, design, anchor, t0: piece.t0 ?? t, faceToward, ...heights,
    groundImport, ...pieceDirection(piece, anchor, notes, recipe.usesLine), text: piece.text, glyphs: piece.glyphs,
  };
}

function replaceFile(file: string, content: string) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, content, "utf8");
    renameSync(tmp, file);
  } finally { rmSync(tmp, { force: true }); }
}

function save(source: string, updated: string, saved: Record<string, RecipeInput>) {
  mkdirSync("tools/out/gfx", { recursive: true });
  replaceFile(itemsFile, updated);
  try {
    replaceFile(savedFile, JSON.stringify(saved, null, 2) + "\n");
  } catch (error) {
    replaceFile(itemsFile, source);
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
  let previewTokens = 0;
  let validate: Awaited<ReturnType<typeof projectValidator>> | undefined;

  async function build(kind: string, input: RecipeInput) {
    const built = recipeFor(kind).build(input);
    const item = { ...built.item } as GfxItem;
    checkEngine(engine, kind, item.design, !!GFX.fit);
    designOf(item);
    const imports = built.imports.map(({ name, path }) => `import ${name} from "${path}" with { type: "json" };`);
    for (const { path } of built.imports) {
      const file = resolve("src", path);
      if (existsSync(file)) Object.assign(item, { ground: json(file) });
      else if (!request.dryRun || item.wake) throw new Error(`Missing ${path} (not measured yet)`);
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
    completed.add(input.name);
    console.log(`${input.name}  anchor (${input.anchor.u}, ${input.anchor.v}) ground ${input.ground} m  design ${item.design}  t0 ${item.t0}`);
  }

  function failed(name: string, error: unknown) {
    console.error(`${name}  ${message(error)}`);
    process.exitCode = 1;
  }
  for (const [index, piece] of request.pieces.entries()) {
    const name = pieceName(piece.note, piece.kind, index);
    try {
      checkEngine(engine, piece.kind, piece.design, !!GFX.fit);
      const choice = chooseDesign(piece.kind, piece.design, place, treatments);
      checkEngine(engine, piece.kind, choice.design, !!GFX.fit);
      if (choice.note) console.log(choice.note);
      const needsNotes = [piece.note, piece.toNote, piece.targetNote].some(id => id !== undefined);
      const input = inputFor(piece, name, choice.design, needsNotes ? projectNotes() : []);
      if (!request.dryRun && (piece.kind === "dimension" || piece.alongWalk !== undefined)) {
        throw new Error("Preview with --dry-run until the underside or walk direction is measured.");
      }
      await build(piece.kind, input);
    } catch (error) { failed(name, error); }
  }
  for (const name of new Set(request.set.map(edit => edit.name))) {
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
    save(source, updated, saved);
    checkPieces([...completed]);
    if (!request.noStills) {
      const names = request.stillsOnly ? new Set([...GFX.items.map(it => it.name), ...completed]) : completed;
      renderStills([...names]);
    }
  }
}

try {
  const request = parseArgs(process.argv.slice(2));
  if (request.fields !== undefined || request.dryRun || (!request.pieces.length && !request.set.length)) {
    await run(request);
  } else {
    const lock = itemsFile + ".gfx-add.lock";
    const fd = openSync(lock, "wx");
    try { await run(request); } finally { closeSync(fd); rmSync(lock); }
  }
} catch (error) {
  console.error(message(error));
  process.exitCode = 1;
}
