import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BackgroundConflictError,
  checkBackgroundBody,
  hasBackgroundStatement,
  setBackground,
  writeBlockingBackground,
} from "../src/blockingEdit.mts";

const src = (line: string) =>
  `export const LENS_HFOV = 64;\n// BACKGROUND is described above\n${line}\nexport const TURN_PEAK_DEG = 30;\n`;

test("null to a color", () => {
  assert.equal(
    setBackground(src("export const BACKGROUND: Background | null = null;"), { color: [1, 0.502, 0] }),
    src("export const BACKGROUND: Background | null = { color: [1, 0.502, 0] };"),
  );
});

test("a statement over several lines, to a sky, and back to null", () => {
  const many = src("export const BACKGROUND = {\n  sky: { top: [0, 0, 1], low: [1, 1, 1] },\n};");
  const sky = setBackground(many, { sky: { top: [0.25, 0.45, 0.9], low: [0.8, 0.86, 0.95] } });
  assert.equal(
    sky,
    src(
      "export const BACKGROUND: Background | null = { sky: { top: [0.25, 0.45, 0.9], low: [0.8, 0.86, 0.95] } };",
    ),
  );
  assert.equal(setBackground(sky, null), src("export const BACKGROUND: Background | null = null;"));
});

test("no BACKGROUND statement throws, and a comment that names it does not count", () => {
  assert.throws(
    () => setBackground("// export const BACKGROUND = null;\nexport const X = 1;\n", null),
    /made before backgrounds/,
  );
  assert.throws(
    () => setBackground("/* export const BACKGROUND = null; */\nexport const X = 1;\n", null),
    /made before backgrounds/,
  );
  assert.equal(hasBackgroundStatement("// export const BACKGROUND = null;\nexport const X = 1;\n"), false);
  assert.equal(hasBackgroundStatement(src("export const BACKGROUND = null;")), true);
});

test("CRLF line ends are kept", () => {
  const crlf = src("export const BACKGROUND: Background | null = null;").replaceAll("\n", "\r\n");
  assert.equal(setBackground(crlf, { color: [0, 0, 0] }).includes("\r\n"), true);
  assert.equal(setBackground(crlf, { color: [0, 0, 0] }).replaceAll("\r\n", "\n").includes("\r"), false);
});

test("checkBackgroundBody accepts valid values and rejects out-of-range or malformed bodies", () => {
  assert.equal(checkBackgroundBody({ background: null }), null);
  assert.deepEqual(checkBackgroundBody({ background: { color: [0, 0.5, 1] } }), { color: [0, 0.5, 1] });
  assert.deepEqual(
    checkBackgroundBody({ background: { sky: { top: [0.25, 0.45, 0.9], low: [0.8, 0.86, 0.95] } } }),
    { sky: { top: [0.25, 0.45, 0.9], low: [0.8, 0.86, 0.95] } },
  );
  assert.throws(() => checkBackgroundBody({}), /background/);
  assert.throws(() => checkBackgroundBody({ background: { color: [-0.01, 0, 0] } }), /0 to 1/);
  assert.throws(() => checkBackgroundBody({ background: { color: [1.01, 0, 0] } }), /0 to 1/);
  assert.throws(() => checkBackgroundBody({ background: { color: [0, NaN, 0] } }), /0 to 1/);
  assert.throws(
    () => checkBackgroundBody({ background: { sky: { top: [0, 0, 0], low: [0, 2, 0] } } }),
    /0 to 1/,
  );
  assert.throws(() => checkBackgroundBody({ background: { color: [0, 0, 0], extra: 1 } }), /background/);
  assert.throws(() => checkBackgroundBody({ background: null, extra: 1 }), /background/);
});

test("writeBlockingBackground refuses with conflict if the file changes between read and rename", () => {
  const dir = mkdtempSync(join(tmpdir(), "review-bg-race-"));
  try {
    const srcDir = join(dir, "src");
    mkdirSync(srcDir, { recursive: true });
    const file = join(srcDir, "blocking.ts");
    const initial = src("export const BACKGROUND: Background | null = null;").replaceAll("\n", "\r\n");
    writeFileSync(file, initial, "utf8");

    const external = `${initial}// external edit\r\n`;
    assert.throws(
      () =>
        writeBlockingBackground(dir, { color: [1, 0, 1] }, {
          beforeRename: () => {
            writeFileSync(file, external, "utf8");
          },
        }),
      (err: unknown) => err instanceof BackgroundConflictError,
    );
    assert.equal(readFileSync(file, "utf8"), external);
    assert.deepEqual(readdirSync(srcDir), ["blocking.ts"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
