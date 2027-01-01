// One short-lived process per trusted project. Evaluate staged blocking variants with
// the project's own walker and Review's Three fallback. Never install a candidate here.
import { readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

type Step = { u: number; v: number; speed?: number; dwell?: number };
type Goal = { name: string; point: [number, number, number] };
type Plan = { subjects: Goal[]; opening: string; reveal?: string; duration?: number; routes: Step[][]; fromStarter: boolean };
const [project, dir] = process.argv.slice(2);
const plan: Plan = JSON.parse(readFileSync(resolve(dir, "plan.json"), "utf8"));
const original = resolve(project, "src/blocking.ts");
const source = readFileSync(original, "utf8");
const localStabilizer = plan.fromStarter && !source.includes("STUDIO_STABILIZE") &&
  readFileSync(resolve(project, "src/motion.ts"), "utf8").includes("STUDIO_STABILIZE");
const file = ts.createSourceFile(original, source, ts.ScriptTarget.Latest, true);
const edits = new Map<string, ts.Expression>();
for (const stmt of file.statements) {
  if (!ts.isVariableStatement(stmt) || !stmt.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
  for (const d of stmt.declarationList.declarations) {
    if (!ts.isIdentifier(d.name) || !d.initializer) continue;
    const name = d.name.text;
    if (!["PATH", "LOOKS", "SUBJ"].includes(name)) continue;
    if (edits.has(name)) throw Error("Ambiguous blocking declaration: " + name);
    edits.set(name, d.initializer);
  }
}
if (edits.size !== 3) throw Error("Expected a walk with exported PATH, LOOKS and SUBJ.");
const field = (name: string) => {
  if (name === "path") return name;
  if (!/^[a-z][a-z0-9_]*$/.test(name)) throw Error("A subject needs a simple name.");
  return name;
};
type Measured = { name: string; u: number; v: number; y: number };
// Other parts of a film (including pupil boosts) can refer to named subjects
// even when they have no gaze key. Never delete or silently retarget those names.
function mergeSubjects(existing: Measured[]) {
  const init = edits.get("SUBJ")!;
  if (!ts.isObjectLiteralExpression(init) || init.properties.some(p =>
    !ts.isPropertyAssignment(p) || !(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)))) {
    throw Error("Keep this walk. Use a SUBJ object with explicit named points before planning again.");
  }
  // The original example point isn't a measured landmark. Only drop it for the
  // unmodified starter (independent frame/background changes are harmless).
  const normalize = (s: string) => s.replaceAll("\r\n", "\n").replace(/^export const (SHAPE|BACKGROUND): [^;\n]+;$/gm, "");
  const placeholder = plan.fromStarter && existing.length === 1 && existing[0].name === "ahead"
    && normalize(source) === normalize(readFileSync(resolve(import.meta.dirname, "../../core/src/blocking.ts"), "utf8"))
    && !/\bahead\b/.test(readFileSync(resolve(project, "src/gfxItems.ts"), "utf8"));
  const additions: string[] = [];
  for (const goal of plan.subjects) {
    const name = field(goal.name);
    const previous = !placeholder && existing.find(s => s.name === name);
    if (previous) {
      if (![previous.u, previous.v, previous.y].every((n, i) => Math.abs(n - goal.point[i]) < 1e-5)) {
        throw Error("Subject " + name + " already points elsewhere. Give the new landmark a distinct name in the brief.");
      }
    } else additions.push("  " + name + ": at(" + goal.point.join(", ") + "),");
  }
  const text = placeholder ? "{\n}" : init.getText(file);
  if (!additions.length) return text;
  // Insert before existing properties so both trailing commas and comments survive.
  return "{\n" + additions.join("\n") + text.slice(1);
}
const literal = (entries: unknown[]) => "[\n" + entries.map(e =>
  "  " + JSON.stringify(e).replace(/"([a-z]+)":/g, "$1: ") + ",").join("\n") + "\n]";
function candidate(path: Step[], turn: number) {
  const looks = [{ a: ["arr", 0], o: 0, target: field(plan.opening), dur: 0.01 }];
  if (plan.reveal) looks.push({ a: ["arr", 1], o: 1, target: field(plan.reveal), dur: turn });
  const value = new Map([["PATH", literal(path)], ["LOOKS", literal(looks)],
    ["SUBJ", subjects]]);
  // Update just the three initializers. Keep the user's lens, background, grade and all unrelated code.
  let code = source;
  for (const [name, init] of [...edits].sort((a, b) => b[1].pos - a[1].pos)) {
    code = code.slice(0, init.getStart(file)) + value.get(name) + code.slice(init.end);
  }
  if (localStabilizer) code += "\n// Buffer up to 1.8 seconds for stabilization so later turns leave earlier samples alone.\nexport const STUDIO_STABILIZE = true;\n";
  return code.replace(/^\/\*\*\s+\* Blocking: the walk for THIS film\. PLACEHOLDER: two waypoints[^]*?src\/motion\.ts is/,
                      "/**\n * Measured walking draft for route and framing review. src/motion.ts is");
}

const asURL = (p: string) => pathToFileURL(p).href;
const motionURL = asURL(resolve(project, "src/motion.ts"));
const originalURL = asURL(original);
let staged = originalURL;
registerHooks({
  resolve(specifier, context, next) {
    try {
      const result = next(specifier, context.parentURL === staged ? { ...context, parentURL: originalURL } : context);
      if (result.url === originalURL) return { ...result, url: staged };
      return result;
    } catch (err) {
      if (specifier !== "three" && !specifier.startsWith("three/")) throw err;
      return next(specifier, { ...context, parentURL: import.meta.url });
    }
  },
});

let serial = 0;
async function evaluate(code?: string) {
  if (code !== undefined) {
    const path = resolve(dir, "candidate-" + ++serial + ".ts");
    writeFileSync(path, code, { flag: "wx" });
    staged = asURL(path);
  }
  const motion = await import(motionURL + "?draft=" + serial);
  if (motion.MOVE !== "walk") throw Error("This proposal is for a walking shot. Keep the current glide.");
  const block = await import(staged);
  return { ...motion.timelineForTools(), focusSource: motion.FOCUS_SOURCE, requestedHeight: block.WALK_LENS_HEIGHT };
}
const control = await evaluate();
const subjects = mergeSubjects(control.subjects);
writeFileSync(resolve(dir, "control.json"), JSON.stringify(control));
for (const [i, path] of plan.routes.entries()) {
  try {
    const last = path[path.length - 1];
    last.dwell = 2;
    const trial = await evaluate(candidate(path, 1));
    const arrival = trial.stops[1]?.arr;
    if (!Number.isFinite(arrival)) throw Error("The walker did not arrive within its duration limit.");
    // Preserve a settled view before the turn, leave room for the stop-button dip,
    // and fit the requested number of frames using the actual stop clock.
    const turn = plan.reveal ? Math.max(1, trial.looks[1].dur,
      1.875 * Math.abs(trial.looks[1].angDeg) / Math.min(26, trial.turnCap ?? 30)) : 0;
    const minHold = plan.reveal ? 1 + turn + 1.4 : 1.5;
    const desired = Math.round((plan.duration ?? 0) * trial.fps) / trial.fps;
    last.dwell = Number(Math.max(minHold, desired - arrival + 0.01).toFixed(5));
    const code = candidate(path, Number(turn.toFixed(5)));
    const timeline = await evaluate(code);
    writeFileSync(resolve(dir, i + ".ts"), code);
    writeFileSync(resolve(dir, i + ".json"), JSON.stringify({ ...timeline, waypoints: path }));
  } catch (err) {
    writeFileSync(resolve(dir, i + ".error"), String(err).slice(0, 300));
  }
}
