import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { loadDrafts, withDraftsLock } from "../src/drafts.mts";
import type { FilmDoc } from "../src/film-types.ts";
import { editProjectFile } from "../src/filmEdit.mts";
import { libraryEntry } from "../src/library.mts";
import { draftFromDrop, needsPoint, stopsFromFilm } from "../src/page/dropView.ts";
import { noteAt } from "../src/page/noteData.ts";
import type { Request } from "../src/requests.mts";
import { json } from "./cdp.mts";

export const closeRequest = (api: string, caller: string, id: string, reply: string, signal: AbortSignal) =>
  json(api + "/requests/" + id + "/close", signal, { caller, reply });

export function makeDraft(film: FilmDoc, item: string, t: number) {
  const entry = libraryEntry("Effects", item);
  if (!entry) throw Error("Unknown Library effect: " + item);
  if (t > film.timeline.durationS || !film.track.frames.length) throw Error("--t is outside the film");
  const frame = Math.min(film.track.frames.length - 1, Math.round(t * film.timeline.fps));
  const base = noteAt(film, frame);
  const effect = { ...entry, group: "Effects" as const };
  const draft = draftFromDrop(effect, t, frame, stopsFromFilm(film), base.where, base.active);
  if (!draft.cue || needsPoint(effect, draft.cue)) throw Error("Choose an effect without a point pick");
  return draft;
}

// Find the array's closing bracket even with nested arrays, comments or a trailing comma.
export function effectsArray(source: string) {
  const file = ts.createSourceFile("blocking.ts", source, ts.ScriptTarget.Latest);
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const { name, initializer } of statement.declarationList.declarations) {
      if (!ts.isIdentifier(name) || name.text !== "EFFECTS" || !initializer || !ts.isArrayLiteralExpression(initializer)) continue;
      return { start: initializer.getStart(file), end: initializer.end, items: initializer.elements };
    }
  }
  throw Error("Expected an EFFECTS array literal in src/blocking.ts");
}

export type Cue = NonNullable<Request["cue"]>;
export function appendEffect(source: string, cue: Cue) {
  const { end, items } = effectsArray(source);
  const pos = end - 1;
  const comma = items.length && !items.hasTrailingComma ? "," : "";
  return source.slice(0, pos) + comma + "\n  " + JSON.stringify(cue) + ",\n" + source.slice(pos);
}

export function blockingEdits(project: string) {
  const path = "src/blocking.ts";
  const backup = readFileSync(join(project, path), "utf8");
  let edited: string | undefined;
  const write = (next: string) => {
    edited = editProjectFile(project, path, source => {
      if (edited === undefined && source !== backup) throw Error(path + " changed before apply");
      return next;
    }, edited);
    return edited;
  };
  return {
    backup, write,
    apply(cue: Cue) { return write(appendEffect(backup, cue)); },
    restore() {
      if (!edited) return;
      editProjectFile(project, path, () => backup, edited);
      edited = undefined;
    },
  };
}

// Closing a request keeps a done entry. Restore the original document, including
// nextId and file absence, only if all other entries are still untouched.
export function draftBackup(project: string) {
  const path = "review/drafts.json";
  const file = join(project, path);
  const keys = new Set<string>();
  const original = withDraftsLock(project, () => ({
    bytes: existsSync(file) ? readFileSync(file, "utf8") : null,
    entries: loadDrafts(project),
  }));
  if (original.entries.some(d => d.status === "open")) throw Error("Project has open drafts");
  return {
    own(key: string) { keys.add(key); },
    restore() {
      withDraftsLock(project, () => {
        const others = loadDrafts(project).filter(d => !d.key || !keys.has(d.key));
        if (JSON.stringify(others) !== JSON.stringify(original.entries)) {
          throw Error("Drafts changed outside the harness, refusing to overwrite them");
        }
        editProjectFile(project, path, () => original.bytes);
      });
    },
  };
}
