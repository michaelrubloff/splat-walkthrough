import { createHash, randomUUID } from "node:crypto";
import { constants, copyFileSync, linkSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type * as TS from "typescript";
import type { EditOp, EntryRef, FilmFile, FilmSources, JsonValue } from "./filmEdit-types.ts";

const ts: typeof TS = createRequire(import.meta.url)("typescript");
const blocking = "src/blocking.ts";
const gfx = "src/gfxItems.ts";
const scene = "src/scene.json";
const filmFiles = [blocking, gfx, scene] as const;

export class EditConflictError extends Error {
  override name = "EditConflictError";
  readonly status = 409;
  /** True when the file changed under the write (not, say, a file that is not UTF-8 text). */
  readonly changed: boolean;
  constructor(message: string, changed = false) {
    super(message);
    this.changed = changed;
  }
}

export class EditRefusedError extends Error {
  override name = "EditRefusedError";
  readonly status = 422;
  constructor(reason: string) {
    super(`${reason} Send it to the agent instead.`);
  }
}

function refuse(reason: string): never {
  throw new EditRefusedError(reason);
}

function conflict(rel: string): never {
  // The same text as the v1.json sample: the next step for a client of the routes.
  throw new EditConflictError(`${rel} changed since the edit was based on it. Fetch GET /api/v1/versions and try again.`, true);
}

function checkInside(root: string, path: string) {
  const name = relative(root, path);
  if (isAbsolute(name) || name === ".." || name.startsWith(".." + sep)) {
    refuse("Choose a project-relative file.");
  }
}

function errorCode(err: unknown) {
  return (err as NodeJS.ErrnoException | null)?.code;
}

// Resolve existing links even when the file (or its parent directory) is new.
function physicalPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch (err) {
    const parent = dirname(path);
    if (errorCode(err) !== "ENOENT" || parent === path) throw err;
    return join(physicalPath(parent), basename(path));
  }
}

function projectPath(projectDir: string, rel: string): string {
  const path = resolve(projectDir, rel);
  if (isAbsolute(rel) || path === resolve(projectDir)) refuse("Choose a project-relative file.");
  checkInside(projectDir, path);
  const root = physicalPath(resolve(projectDir));
  const parent = physicalPath(dirname(path));
  checkInside(root, parent);
  const target = join(parent, basename(path));
  checkInside(root, physicalPath(target));
  return target;
}

function snapshot(path: string) {
  try {
    const stat = statSync(path);
    return { mtime: stat.mtimeMs, bytes: readFileSync(path) };
  } catch (err) {
    if (errorCode(err) === "ENOENT") return null;
    throw err;
  }
}

const version = (bytes: Buffer | undefined) => bytes ? createHash("sha256").update(bytes).digest("hex") : "";

function utf8(bytes: Buffer, rel: string): string {
  const source = bytes.toString("utf8");
  if (!Buffer.from(source).equals(bytes)) throw new EditConflictError(`${rel} is not valid UTF-8 text`);
  return source;
}

export function fileVersion(projectDir: string, rel: string): string {
  return version(snapshot(projectPath(projectDir, rel))?.bytes);
}

const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));
const BUSY = ["EPERM", "EACCES", "EBUSY"];

/**
 * Runs `step` until it succeeds, for up to half a second while Windows holds the file (an indexer, a virus scanner or an
 * editor locks it for a moment: EPERM, EACCES, EBUSY). Any other error is thrown at once.
 */
export function retryWhileBusy<T>(step: () => T, ms = 500): T {
  const deadline = Date.now() + ms;
  while (true) {
    try {
      return step();
    } catch (err) {
      if (!BUSY.includes(errorCode(err) ?? "") || Date.now() >= deadline) throw err;
      Atomics.wait(sleepBuffer, 0, 0, 10);
    }
  }
}

// Creates `path` from `temp` only if the path is still absent. A file system without hard links (exFAT, FAT32 on an
// external drive) refuses the link: copy instead, also create-only.
function createOnly(temp: string, path: string): void {
  try {
    linkSync(temp, path);
  } catch (err) {
    if (errorCode(err) === "EEXIST" || errorCode(err) === "ENOENT") throw err;
    copyFileSync(temp, path, constants.COPYFILE_EXCL);
  }
}

export function editProjectFile(projectDir: string, rel: string, edit: (src: string | null) => string | null, baseVersion?: string): string {
  const path = projectPath(projectDir, rel);
  const before = snapshot(path);
  const originalVersion = version(before?.bytes);
  if (baseVersion !== undefined && baseVersion !== originalVersion) conflict(rel);
  const source = before && utf8(before.bytes, rel);
  const next = edit(source);
  const verify = () => {
    let current;
    try { current = snapshot(path); } catch { conflict(rel); }
    if (current?.mtime !== before?.mtime || (current && before && !current.bytes.equals(before.bytes))) conflict(rel);
  };
  if (next === source) {
    verify();
    return originalVersion;
  }
  const bytes = next === null ? undefined : Buffer.from(next);
  let temp: string | undefined;
  try {
    if (bytes) {
      if (!before) mkdirSync(dirname(path), { recursive: true });
      temp = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
      writeFileSync(temp, bytes, { flag: "wx" });
    }
    return retryWhileBusy(() => {
      verify();
      try {
        if (!temp) unlinkSync(path);
        else if (!before) createOnly(temp, path);
        else {
          renameSync(temp, path);
          temp = undefined;
        }
        return version(bytes);
      } catch (err) {
        if (errorCode(err) === "EEXIST" || errorCode(err) === "ENOENT") conflict(rel);
        throw err;
      }
    });
  } finally {
    if (temp) {
      try { unlinkSync(temp); } catch { /* Preserve the write error. */ }
    }
  }
}

function parse(sources: FilmSources, name: FilmFile): TS.SourceFile {
  const source = sources[name];
  if (source === undefined) refuse(`The project has no ${name}.`);
  if (name === scene) {
    try { JSON.parse(source); } catch { refuse(`${name} contains invalid JSON.`); }
  }
  const file = name === scene ? ts.parseJsonText(name, source) : ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);
  // The compiler records syntax diagnostics on the parsed tree without building a program.
  if ((file as TS.SourceFile & { parseDiagnostics?: readonly TS.Diagnostic[] }).parseDiagnostics?.length) {
    refuse(`${name} contains invalid syntax.`);
  }
  return file;
}

function unwrap(expr: TS.Expression): TS.Expression {
  while (ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr) || ts.isParenthesizedExpression(expr)) expr = expr.expression;
  return expr;
}

function exportedConst(file: TS.SourceFile, name: string) {
  const matches = file.statements.filter(ts.isVariableStatement).flatMap(statement =>
    statement.declarationList.declarations.filter(decl => ts.isIdentifier(decl.name) && decl.name.text === name)
      .map(decl => ({ statement, decl })));
  const match = matches[0];
  if (matches.length !== 1 || !(match.statement.declarationList.flags & ts.NodeFlags.Const) ||
      !match.statement.modifiers?.some(mod => mod.kind === ts.SyntaxKind.ExportKeyword) || !match.decl.initializer) {
    refuse(`Cannot locate a single exported const ${name}.`);
  }
  return { ...match, value: unwrap(match.decl.initializer) };
}

function fields(expr: TS.Expression) {
  if (!ts.isObjectLiteralExpression(expr)) refuse("Expected an object literal.");
  const result = new Map<string, TS.PropertyAssignment>();
  for (const prop of expr.properties) {
    if (!ts.isPropertyAssignment(prop) || !(ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) || ts.isNumericLiteral(prop.name))) {
      refuse("The object contains a computed or nonliteral property.");
    }
    if (result.has(prop.name.text)) refuse("The object has duplicate properties.");
    result.set(prop.name.text, prop);
  }
  return result;
}

function element(expr: TS.Expression, index: number) {
  if (!ts.isArrayLiteralExpression(expr) || !Number.isInteger(index) || index < 0 || index >= expr.elements.length ||
      expr.elements.slice(0, index + 1).some(ts.isSpreadElement)) refuse("Cannot locate this array entry.");
  return expr.elements[index];
}

function literal(expr: TS.Expression): JsonValue {
  expr = unwrap(expr);
  if (ts.isObjectLiteralExpression(expr)) return Object.fromEntries([...fields(expr)].map(([key, prop]) => [key, literal(prop.initializer)]));
  if (ts.isArrayLiteralExpression(expr)) return expr.elements.map(literal);
  if (ts.isStringLiteralLike(expr)) return expr.text;
  if (ts.isNumericLiteral(expr)) return Number(expr.text);
  if (ts.isPrefixUnaryExpression(expr) && expr.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(expr.operand)) return -Number(expr.operand.text);
  if (expr.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (expr.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (expr.kind === ts.SyntaxKind.NullKeyword) return null;
  return refuse("The entry contains a nonliteral value.");
}

function listEntry(file: TS.SourceFile, ref: Exclude<EntryRef, { list: "SCENE" }>) {
  let array = exportedConst(file, ref.list).value;
  if (ref.list === "GFX") {
    const items = fields(array).get("items");
    if (!items) refuse("GFX has no items property.");
    array = unwrap(items.initializer);
  }
  if (!ts.isArrayLiteralExpression(array)) refuse(`${ref.list} needs an array literal.`);
  return { array, item: element(array, ref.index) };
}

export function filesFor(sources: FilmSources, ref: EntryRef): FilmFile[] {
  if (ref.list === "SCENE") return [scene];
  if (ref.list !== "GFX") return [blocking];
  const { item } = listEntry(parse(sources, gfx), ref);
  return ts.isIdentifier(unwrap(item)) ? [gfx, blocking] : [gfx];
}

function namedImport(file: TS.SourceFile, id: TS.Identifier) {
  const matches = file.statements.filter(ts.isImportDeclaration).flatMap(statement => {
    const clause = statement.importClause;
    const bindings = clause?.namedBindings;
    if (!ts.isStringLiteral(statement.moduleSpecifier) || statement.moduleSpecifier.text !== "./blocking.ts" ||
        clause?.isTypeOnly || !bindings || !ts.isNamedImports(bindings)) return [];
    return bindings.elements.filter(spec => !spec.isTypeOnly && spec.name.text === id.text)
      .map(spec => ({ statement, bindings, spec }));
  });
  if (matches.length !== 1) refuse("Cannot locate this graphic's import from blocking.ts.");
  return matches[0];
}

type Splice = { start: number; end: number; text: string };
const replace = (start: number, end: number, text = ""): Splice => ({ start, end, text });

function splice(file: TS.SourceFile, changes: Splice[]): string {
  return changes.sort((a, b) => b.start - a.start).reduce((text, change) =>
    text.slice(0, change.start) + change.text + text.slice(change.end), file.text);
}

function commaAfter(file: TS.SourceFile, node: TS.Node): number | undefined {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, file.text, undefined, node.end);
  return scanner.scan() === ts.SyntaxKind.CommaToken ? scanner.getTokenPos() : undefined;
}

// Remove the line as well when it contains only the deleted syntax.
function removeSpan(file: TS.SourceFile, start: number, end: number): Splice {
  const line = file.text.lastIndexOf("\n", start - 1) + 1;
  const tail = /^[ \t]*(?:\r?\n|$)/.exec(file.text.slice(end));
  if (tail && /^[ \t]*$/.test(file.text.slice(line, start))) return replace(line, end + tail[0].length);
  const gap = /^[ \t]*/.exec(file.text.slice(end))![0];
  return replace(start, end + gap.length);
}

function removeMember(file: TS.SourceFile, members: readonly TS.Node[], node: TS.Node): Splice[] {
  const comma = commaAfter(file, node);
  const start = node.getStart(file);
  if (comma !== undefined) {
    if (/^\s*$/.test(file.text.slice(node.end, comma))) return [removeSpan(file, start, comma + 1)];
    // A comment between the value and the comma belongs to the source.
    return [removeSpan(file, start, node.end), replace(comma, comma + 1)];
  }
  const changes = [removeSpan(file, start, node.end)];
  const previous = members[members.indexOf(node) - 1];
  if (previous) {
    const separator = commaAfter(file, previous);
    if (separator === undefined) refuse("Cannot locate the entry separator.");
    changes.push(replace(separator, separator + 1));
  }
  return changes;
}

function insertField(file: TS.SourceFile, obj: TS.ObjectLiteralExpression, key: string, value: string): Splice[] {
  const name = file.fileName !== scene && /^[a-zA-Z_$][\w$]*$/.test(key) ? key : JSON.stringify(key);
  const field = `${name}: ${value}`;
  const last = obj.properties.at(-1);
  const comma = last && commaAfter(file, last);
  const close = obj.end - 1;
  const closeLine = file.text.lastIndexOf("\n", close - 1) + 1;
  const indent = file.text.slice(closeLine, close);
  if (/^[ \t]*$/.test(indent) && closeLine > obj.getStart(file)) {
    const changes: Splice[] = [];
    if (last && comma === undefined) changes.push(replace(last.end, last.end, ","));
    const lastLine = last && file.text.lastIndexOf("\n", last.getStart(file) - 1) + 1;
    const lastIndent = last && file.text.slice(lastLine, last.getStart(file));
    const pad = lastIndent && /^[ \t]+$/.test(lastIndent) ? lastIndent : indent + "  ";
    const newline = file.text.slice(closeLine - 2, closeLine) === "\r\n" ? "\r\n" : "\n";
    changes.push(replace(closeLine, closeLine, pad + field + (comma !== undefined ? "," : "") + newline));
    return changes;
  }
  const at = comma !== undefined ? comma + 1 : last?.end ?? obj.getStart(file) + 1;
  const prefix = !last ? "" : comma !== undefined ? " " : ", ";
  return [replace(at, at, prefix + field + (comma !== undefined ? "," : ""))];
}

function checkedJsonValue(value: unknown, ancestors = new Set<object>()): JsonValue {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const invalid = "Choose a value that JSON can represent.";
  if (typeof value !== "object" || ancestors.has(value)) refuse(invalid);

  // Serialize a checked copy so getters and toJSON hooks cannot substitute a different value.
  ancestors.add(value);
  let copy: JsonValue;
  if (Array.isArray(value)) {
    if (Reflect.ownKeys(value).length !== value.length + 1) refuse(invalid);
    copy = Array.from({ length: value.length }, (_, i) => {
      if (!Object.hasOwn(value, i)) refuse(invalid);
      return checkedJsonValue(value[i], ancestors);
    });
  } else {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) refuse(invalid);
    const keys = Object.keys(value);
    if (keys.length !== Reflect.ownKeys(value).length) refuse(invalid);
    copy = Object.fromEntries(keys.map(key => [key, checkedJsonValue(Reflect.get(value, key), ancestors)]));
  }
  ancestors.delete(value);
  return copy;
}

function editValue(file: TS.SourceFile, root: TS.Expression, path: (string | number)[], op: Exclude<EditOp, { op: "delete" }>, subject: string) {
  let node = unwrap(root);
  let prop: TS.PropertyAssignment | undefined;
  let parent: TS.ObjectLiteralExpression | undefined;
  const heading = [subject, ...path.slice(-1)].join(" ");
  const next = op.op === "set" ? JSON.stringify(checkedJsonValue(op.value)) : "unset";
  for (const [index, segment] of path.entries()) {
    prop = undefined;
    parent = undefined;
    if (typeof segment === "number") node = unwrap(element(node, segment));
    else {
      if (!ts.isObjectLiteralExpression(node)) refuse("Expected an object literal.");
      parent = node;
      prop = fields(node).get(segment);
      if (!prop) {
        if (op.op !== "set" || index !== path.length - 1) refuse("Cannot locate this property.");
        return { text: splice(file, insertField(file, node, segment, next)), label: `${heading} unset \u2192 ${next}` };
      }
      node = unwrap(prop.initializer);
    }
  }
  const old = JSON.stringify(literal(node));
  let changes: Splice[];
  if (op.op === "unset") {
    if (!prop || !parent) refuse("Choose an object property to unset.");
    changes = removeMember(file, parent.properties, prop);
  } else changes = [replace(node.getStart(file), node.end, next)];
  return { text: splice(file, changes), label: `${heading} ${old} \u2192 ${next}` };
}

function checkUses(file: TS.SourceFile, names: string[], allowed: TS.Node[]) {
  function visit(node: TS.Node) {
    if (ts.isIdentifier(node) && names.includes(node.text) && !allowed.includes(node)) {
      refuse("This named graphic is used elsewhere.");
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
}

function editSources(sources: FilmSources, op: EditOp): { sources: FilmSources; label: string } {
  const ref = op.ref;
  if (ref.list === "SCENE") {
    const file = parse(sources, scene);
    const stmt = file.statements[0];
    if (ref.key !== "theme" || !stmt || !ts.isExpressionStatement(stmt)) refuse("Cannot locate the film theme.");
    const change: Exclude<EditOp, { op: "delete" }> = op.op === "delete" ? { op: "unset", ref, path: [] } : op;
    const result = editValue(file, stmt.expression, [ref.key, ...change.path], change, "scene");
    return { sources: { ...sources, [scene]: result.text }, label: result.label };
  }

  const listFile = parse(sources, ref.list === "GFX" ? gfx : blocking);
  const { array, item } = listEntry(listFile, ref);
  let file = listFile;
  let entry = unwrap(item);
  let named: { binding: ReturnType<typeof namedImport>; constant: ReturnType<typeof exportedConst>; id: TS.Identifier } | undefined;
  if (ref.list === "GFX" && ts.isIdentifier(entry)) {
    const binding = namedImport(listFile, entry);
    file = parse(sources, blocking);
    const constant = exportedConst(file, (binding.spec.propertyName ?? binding.spec.name).text);
    named = { binding, constant, id: entry };
    entry = constant.value;
  }
  const value = literal(entry);
  const record = value && typeof value === "object" && !Array.isArray(value) ? value : undefined;
  if (ref.list === "GFX" && (typeof record?.name !== "string" || record.name !== ref.name)) refuse("The graphic name has changed.");
  const subject = ref.list === "GFX" ? ref.name : typeof record?.kind === "string" ? record.kind : `${ref.list}[${ref.index}]`;
  if (op.op !== "delete") {
    const result = editValue(file, entry, op.path, op, subject);
    return { sources: { ...sources, [file.fileName]: result.text }, label: result.label };
  }

  const next = { ...sources };
  const removals = removeMember(listFile, array.elements, item);
  if (named) {
    const { id, binding: { statement, spec, bindings }, constant } = named;
    const exported = (spec.propertyName ?? spec.name).text;
    checkUses(file, [exported], [constant.decl.name]);
    checkUses(listFile, [id.text, exported], [id, spec.name, ...(spec.propertyName ? [spec.propertyName] : [])]);
    if (bindings.elements.length > 1) removals.push(...removeMember(listFile, bindings.elements, spec));
    else if (statement.importClause?.name) {
      const comma = commaAfter(listFile, statement.importClause.name);
      if (comma === undefined) refuse("Cannot locate the graphic's import separator.");
      removals.push(replace(comma, comma + 1), replace(bindings.getStart(listFile), bindings.end, /\w/.test(listFile.text[bindings.end]) ? " " : ""));
    } else removals.push(removeSpan(listFile, statement.getStart(listFile), statement.end));
    const declarations = constant.statement.declarationList.declarations;
    next[blocking] = splice(file, declarations.length > 1 ? removeMember(file, declarations, constant.decl)
      : [removeSpan(file, constant.statement.getStart(file), constant.statement.end)]);
  }
  next[ref.list === "GFX" ? gfx : blocking] = splice(listFile, removals);
  return { sources: next, label: `delete ${subject}` };
}

export function applyToSources(sources: FilmSources, op: EditOp): { sources: FilmSources; label: string } {
  const result = editSources(sources, op);
  for (const file of filmFiles) {
    if (result.sources[file] !== sources[file]) parse(result.sources, file);
  }
  return result;
}

/** One edit, or several applied together: all on the in-memory sources, one write per file, one compare-and-swap. */
export function applyEdit(projectDir: string, edit: EditOp | EditOp[], base: Partial<Record<FilmFile, string>>): {
  versions: Record<FilmFile, string>; label: string; files: FilmFile[];
} {
  const ops = Array.isArray(edit) ? edit : [edit];
  const sources: FilmSources = {};
  let current: FilmSources = sources;
  const versions: Record<FilmFile, string> = { [blocking]: "", [gfx]: "", [scene]: "" };
  const snapshots = new Map<FilmFile, Buffer>();
  for (const name of filmFiles) {
    const bytes = snapshot(projectPath(projectDir, name))?.bytes;
    if (bytes) snapshots.set(name, bytes);
    versions[name] = version(bytes);
  }
  const loaded = new Set<FilmFile>();
  function load(name: FilmFile) {
    if (loaded.has(name)) return;
    loaded.add(name);
    if (base[name] !== versions[name]) conflict(name);
    const bytes = snapshots.get(name);
    if (bytes) {
      sources[name] = utf8(bytes, name);
      if (current !== sources) current = { ...current, [name]: sources[name] };
    }
  }
  const dependencies = new Set<FilmFile>();
  const labels: string[] = [];
  for (const op of ops) {
    const primary = op.ref.list === "SCENE" ? scene : op.ref.list === "GFX" ? gfx : blocking;
    load(primary);
    dependencies.add(primary);
    for (const file of filesFor(current, op.ref)) {
      load(file);
      dependencies.add(file);
    }
    const result = applyToSources(current, op);
    current = result.sources;
    labels.push(result.label);
  }
  const files = [...dependencies].filter(name => current[name] !== sources[name]);
  function verifyDependencies() {
    for (const name of dependencies) if (fileVersion(projectDir, name) !== versions[name]) conflict(name);
  }
  verifyDependencies();
  const written: FilmFile[] = [];
  try {
    for (const name of files) {
      versions[name] = editProjectFile(projectDir, name, () => current[name]!, versions[name]);
      written.push(name);
    }
    verifyDependencies();
  } catch (err) {
    for (const name of written.reverse()) {
      try { editProjectFile(projectDir, name, () => sources[name]!, versions[name]); }
      catch { /* An intervening edit takes precedence. Report the original failure. */ }
    }
    throw err;
  }
  return { versions, label: labels.join(", "), files };
}
