import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { makeProject } from "../../tutorial/lib/project.mts";
import { removeTempProject, WAIT_MS } from "./helpers.mts";

/** A made-up scan of two splats. No test here needs the real one. */
export const TINY_SPLATS = 2;
export const tinyPly = (count = TINY_SPLATS): Buffer => {
  const names = ["x", "y", "z", "f_dc_0", "f_dc_1", "f_dc_2", "opacity", "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3"];
  const header = ["ply", "format binary_little_endian 1.0", `element vertex ${count}`, ...names.map(n => `property float ${n}`), "end_header", ""].join("\n");
  return Buffer.concat([Buffer.from(header), Buffer.alloc(count * names.length * 4)]);
};

/** A temporary folder under its long name. CI gives the temp folder in its short Windows form. */
export const tempFolder = (t: TestContext, name = "tutorial-"): string => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), name)));
  t.after(() => removeTempProject(dir));
  return dir;
};

/** The tutorial's own project, made the way the start command makes it. */
export const tutorialProject = (t: TestContext): string => {
  const dir = tempFolder(t);
  const scan = join(dir, "scan.ply");
  writeFileSync(scan, tinyPly());
  return makeProject({ scan, folder: dir });
};

/** Run the project's own effect check, as a learner or an agent would. */
export const checkEffects = (dir: string): string => {
  const r = spawnSync(process.execPath, ["scripts/fxcheck.mts"], { cwd: dir, encoding: "utf8", timeout: WAIT_MS });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /^FAIL/m);
  return r.stdout;
};

/** Put whole `export const NAME = ...;` statements in place of the film's own. */
export const applyStatements = (dir: string, code: string): void => {
  const file = join(dir, "src/blocking.ts");
  let source = readFileSync(file, "utf8");
  const parts = code.trim().split(/^(?=export const )/m);
  for (const part of parts) {
    const name = /^export const (\w+)/.exec(part)?.[1];
    assert.ok(name, `not a whole statement: ${part}`);
    const old = new RegExp(`^export const ${name}\\b[^]*?;[^\\n]*$`, "m");
    assert.match(source, old, `${name} is not in the tutorial film`);
    source = source.replace(old, () => part.trim());
  }
  writeFileSync(file, source);
};
