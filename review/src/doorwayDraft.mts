/** Read an existing, trusted Review project. Only the separately imported v1 preset is untrusted. */
import { copyFileSync, cpSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { buildFilm, readProjectPhone } from "./film.mts";
import type { FilmDoc } from "./film-types.ts";
import { aperture, renderIssue, source, starters, unpack } from "./page/doorway/model.ts";
import { preflightCamera, focusCamera } from "./doorwayCamera.mts";

const repo = resolve(import.meta.dirname, "../..");
const load = (file: string) => JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
const write = (file: string, data: unknown) => writeFileSync(file, JSON.stringify(data) + "\n", { flag: "wx" });
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const inside = (folder: string, file: string) => {
  const rel = relative(folder, file);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
};

export function destinationPath(project: string, path: string) {
  const target = resolve(path);
  if (lstatSync(target, { throwIfNoEntry: false })) throw Error("Use a new destination. Existing files and folders are protected.");
  const parent = realpathSync.native(dirname(target));
  if (inside(realpathSync.native(project), parent) || inside(realpathSync.native(repo), parent))
    throw Error("Choose an existing parent outside the source project and checkout.");
  return target;
}

export function checkProject(doc: FilmDoc) {
  if (doc.move !== "glide" || !doc.glide || !doc.values || doc.values.graphics.length || doc.stale.focus || doc.stale.exposure ||
      doc.track.background || doc.track.fx || doc.track.look || doc.track.film?.aperture ||
      !doc.track.focusSource.startsWith("center autofocus"))
    throw Error("Use a focused glide without graphics, effects, applied looks or custom backgrounds.");
  return source(doc.track);
}

export function checkPreset(data: unknown, duration: number) {
  const preset = unpack(data, duration);
  const issue = renderIssue(preset.settings);
  if (issue) throw Error(issue);
  return preset;
}

export { aperture };

export function checkFiles(project: string, places: {files: string[]; added?: string[]}[]) {
  const folder = resolve(project, "public");
  if (!lstatSync(folder).isDirectory()) throw Error("Expected an ordinary public folder.");
  const files = places.flatMap(p => p.files);
  if (files[0] !== "scene.ply" || places.some(p => p.added?.length || !p.files.length || p.files.length > 2) ||
      new Set(files.map(f => f.toLowerCase())).size !== files.length)
    throw Error("Use a pair of distinct captures with optional skies and no extra layers.");
  const identities = new Set<string>();
  return files.map(name => {
    if (!/^[\w-][\w.-]*\.ply$/i.test(name)) throw Error("Expected a plain PLY file name.");
    const path = resolve(folder, name);
    const data = lstatSync(path, {bigint: true});
    if (!data.isFile() || !data.size) throw Error("Missing or linked capture path: " + name);
    const identity = data.dev + "-" + data.ino;
    if (identities.has(identity)) throw Error("Use distinct capture and sky files, including hard links.");
    identities.add(identity);
    return { name, path, dev: data.dev, ino: data.ino, size: data.size, time: data.mtimeNs };
  });
}

/** Finish all measurements in a private sibling. Reserve the destination without replacing
 * another writer, then expose the completion manifest last. Never clean a caller-owned path. */
export function stageDraft<T>(target: string, build: (temp: string) => T) {
  const temp = mkdtempSync(resolve(dirname(target),".doorway-"));
  const identity = lstatSync(temp, {bigint:true});
  try {
    const result = build(temp);
    const names = readdirSync(temp);
    if (!names.includes("draft.json")) throw Error("Incomplete Doorway draft.");
    mkdirSync(target);
    for (const name of names) {
      if (name !== "draft.json") renameSync(resolve(temp,name),resolve(target,name));
    }
    renameSync(resolve(temp,"draft.json"),resolve(target,"draft.json"));
    return result;
  } finally {
    const current = lstatSync(temp,{bigint:true,throwIfNoEntry:false});
    if (current?.isDirectory() && current.dev===identity.dev && current.ino===identity.ino)
      rmSync(temp,{recursive:true});
  }
}

/** Inspect a trusted local source without building a render draft. Both direct builds and
 * recipe reuse must check the same source, captures, floor files and source autofocus. */
export async function inspectProject(input: string) {
  const project = realpathSync.native(input);
  if (!readProjectPhone(project).isRadix) throw Error("Open a Radix project.");
  const doc = await buildFilm(project);
  const s = checkProject(doc);
  const blocking = await import(pathToFileURL(resolve(project, "src/blocking.ts")).href);
  if (blocking.LEANS?.length || Object.keys(blocking.PUPIL_BOOST_MM ?? {}).length)
    throw Error("Leans and pupil overrides are unsupported.");
  const files = checkFiles(project, s.film.places);
  const turnCap = blocking.TURN_PEAK_DEG;
  if (!Number.isFinite(turnCap) || turnCap <= 0) throw Error("Expected a positive turn speed limit.");
  const scene = load(resolve(project, "src/scene.json"));
  const places = [scene, ...scene.places];
  if (places.length !== 2 || !scene.portals || scene.portals.length !== 1 ||
      places.some((p,i) => JSON.stringify([i ? p.file : "scene.ply", ...(p.sky ? [p.sky] : [])]) !== JSON.stringify(s.film.places[i].files)))
    throw Error("Project scans do not agree with the film.");
  for (const f of ["floor.json","floors.json"]) load(resolve(project, "src/generated", f));
  const af = load(resolve(project,"src/generated/afdepth.json"));
  if (af.fps !== s.track.fps || af.frames !== s.track.frameCount || !Array.isArray(af.depth) ||
      af.depth.length !== s.track.frameCount || !af.depth.every((v: number) => Number.isFinite(v) && v > 0 && v <= 30))
    throw Error("Refresh the source autofocus before drafting.");
  return {doc,s,files,turnCap,scene,places};
}

/** This is a render-only project. No queue metadata, approval, export-track script or source edits. */
export async function createDraft(input: string, presetFile: string | null, output: string, python = "python") {
  const project = realpathSync.native(input);
  const target = destinationPath(project, output);
  if (presetFile !== null && (!statSync(presetFile).isFile() || statSync(presetFile).size > 8192))
    throw Error("Choose a small JSON preset.");
  const data = presetFile === null ? undefined : load(presetFile);
  const {doc,s,files,turnCap,scene,places} = await inspectProject(project);
  const preset = presetFile === null ? null : checkPreset(data, s.duration);
  const device = statSync(dirname(target),{bigint:true}).dev;
  if (files.some(file => file.dev !== device))
    throw Error("Choose a destination on the same volume as both captures for hard links.");
  const adapter = resolve(repo,"adapters/hyperframes");
  const generated = ["floor.json","floors.json", ...(preset ? [] : ["afdepth.json"])];
  preflightCamera(s, preset?.settings ?? starters(s)[0], project, doc.glide!);

  return stageDraft(target,temp => {
    const to = (...p: string[]) => resolve(temp,...p);
    for (const part of ["public", "tools/out", "scripts"]) mkdirSync(to(part), {recursive:true});
    for (const path of [resolve(repo,"core/src"), resolve(adapter,"src")]) cpSync(path, to("src"), {recursive:true});
    for (const f of ["package.json","tsconfig.json","scripts/hf-build.mts","scripts/debugOptions.ts"])
      copyFileSync(resolve(adapter,f),to(f));
    const tools = resolve(repo,"core/tools");
    for (const name of readdirSync(tools)) if (name.endsWith(".py")) copyFileSync(resolve(tools,name),to("tools",name));
    copyFileSync(resolve(project,"src/blocking.ts"),to("src/blocking.ts"));
    mkdirSync(to("src/generated"));
    for (const name of generated) copyFileSync(resolve(project,"src/generated",name),to("src/generated",name));
    write(to("src/generated/exposure.json"), {});
    for (const file of files) {
      const out = to("public",file.name);
      linkSync(file.path,out);
      const check = statSync(out, {bigint:true});
      if (file.dev !== check.dev || file.ino !== check.ino || file.size !== check.size || file.time !== check.mtimeNs)
        throw Error("Scan changed while linking " + file.name);
    }
    places.forEach((p,i) => p.ply = to("public",s.film.places[i].files[0]).replaceAll("\\","/"));
    write(to("src/scene.json"),scene);
    const track = preset ? focusCamera(s,preset.settings,temp,python,doc.glide!,turnCap) : s.track;
    // The survey tools needed absolute links in the private folder. Retarget only the new scene.
    places.forEach((p,i) => p.ply = resolve(target,"public",s.film.places[i].files[0]).replaceAll("\\","/"));
    writeFileSync(to("src/scene.json"),JSON.stringify(scene)+"\n");
    if (preset) {
      track.film!.aperture = aperture(preset.settings);
      write(to("preset.json"),preset);
    }
    write(to("tools/out/track.json"),track);
    const manifest = {
      format:"doorway-render-draft", version:1, control: !preset, approved:false, source:hash(s.track),
      track:hash(track), settings:preset && hash(preset.settings), frames:track.frameCount, fps:track.fps,
      size:track.size, scans:files.map(f=>({name:f.name,bytes:Number(f.size),identity:f.dev+"-"+f.ino})),
    };
    write(to("draft.json"),manifest);
    return manifest;
  });
}
