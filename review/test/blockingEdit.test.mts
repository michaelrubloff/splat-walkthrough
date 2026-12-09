import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BackgroundConflictError,
  UNSAFE_BACKGROUND_EDIT_ERROR,
  checkBackgroundBody,
  hasBackgroundStatement,
  hasNightSkyInBlocking,
  setBackground,
  writeBlockingBackground,
  writeBlockingShape,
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

test("missing semicolon before next statement or EOF is refused safely without touching other lines", () => {
  const noSemiBeforeNext = "export const BACKGROUND = null\nexport const TURN_PEAK_DEG = 30;\n";
  assert.throws(
    () => setBackground(noSemiBeforeNext, { color: [1, 0, 1] }),
    (err: unknown) =>
      err instanceof BackgroundConflictError && err.message === UNSAFE_BACKGROUND_EDIT_ERROR,
  );

  const noSemiAtEof = "export const LENS_HFOV = 64;\nexport const BACKGROUND = null\n";
  assert.throws(
    () => setBackground(noSemiAtEof, { color: [1, 0, 1] }),
    (err: unknown) =>
      err instanceof BackgroundConflictError && err.message === UNSAFE_BACKGROUND_EDIT_ERROR,
  );

  const multilineNoSemi =
    "export const BACKGROUND = {\n  color: [1, 0, 1],\n}\nexport const TURN_PEAK_DEG = 30;\n";
  assert.throws(
    () => setBackground(multilineNoSemi, null),
    (err: unknown) =>
      err instanceof BackgroundConflictError && err.message === UNSAFE_BACKGROUND_EDIT_ERROR,
  );

  const midLine = "export const X = 1; export const BACKGROUND = null;\n";
  assert.throws(
    () => setBackground(midLine, null),
    (err: unknown) =>
      err instanceof BackgroundConflictError && err.message === UNSAFE_BACKGROUND_EDIT_ERROR,
  );
});

test("regex literal holding a quote does not fool the scanner into editing a string", () => {
  const withRegexQuote =
    "const re = /'/;\nconst s = 'export const BACKGROUND = 1;';\nexport const BACKGROUND = null;\n";
  const updated = setBackground(withRegexQuote, { color: [1, 0, 1] });
  assert.equal(
    updated,
    "const re = /'/;\nconst s = 'export const BACKGROUND = 1;';\nexport const BACKGROUND: Background | null = { color: [1, 0, 1] };\n",
  );

  const withDoubleQuoteRegex = 'const re = /"/;\nexport const BACKGROUND = null;\n';
  assert.equal(
    setBackground(withDoubleQuoteRegex, { color: [0, 0, 0] }),
    'const re = /"/;\nexport const BACKGROUND: Background | null = { color: [0, 0, 0] };\n',
  );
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

test("hasNightSkyInBlocking reads EFFECTS directly from blocking.ts", () => {
  assert.equal(hasNightSkyInBlocking("export const EFFECTS = [];\n"), false);
  assert.equal(
    hasNightSkyInBlocking(
      'export const EFFECTS: FxCue[] = [{ kind: "night", at: 1, fall: 1, sky: { day: [[0,0,1],[1,1,1]], night: [[0,0,0],[0,0,0]] } }];\n',
    ),
    true,
  );
  assert.equal(
    hasNightSkyInBlocking(
      'export const EFFECTS: FxCue[] = [{ kind: "night", at: 1, fall: 1, stars: { count: 100, radius: 50 } }];\n',
    ),
    false,
  );
  assert.equal(
    hasNightSkyInBlocking(
      'export const EFFECTS: FxCue[] = [{ kind: "night", at: 1, fall: 1, sky: null }];\n',
    ),
    false,
  );
  assert.equal(hasNightSkyInBlocking("export const EFFECTS = [CUSTOM_NIGHT];\n"), null);
});

test("writeBlockingBackground refuses non-UTF-8 files and concurrent edits without modifying the file", () => {
  const dir = mkdtempSync(join(tmpdir(), "review-bg-race-"));
  try {
    const srcDir = join(dir, "src");
    mkdirSync(srcDir, { recursive: true });
    const file = join(srcDir, "blocking.ts");

    // Non-UTF-8 Latin-1 byte (0xe9 = é) must be refused and left untouched.
    const latin1Bytes = Buffer.concat([
      Buffer.from("// caf", "utf8"),
      Buffer.from([0xe9]),
      Buffer.from("\nexport const BACKGROUND: Background | null = null;\n", "utf8"),
    ]);
    writeFileSync(file, latin1Bytes);
    assert.throws(
      () => writeBlockingBackground(dir, { color: [1, 0, 1] }),
      (err: unknown) => err instanceof BackgroundConflictError && /UTF-8/.test(err.message),
    );
    assert.equal(readFileSync(file).equals(latin1Bytes), true);
    assert.deepEqual(readdirSync(srcDir), ["blocking.ts"]);

    // Concurrent edit between read and rename must be refused and preserve the external edit.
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

test("shape edits preserve surrounding bytes and add a typed setting before the lens", { timeout: 10_000 }, async () => {
  const ts = await import("typescript");
  const dir = mkdtempSync(join(tmpdir(), "blocking-shape-"));
  try {
    mkdirSync(join(dir, "src"));
    const path = join(dir, "src", "blocking.ts");
    writeFileSync(join(dir, "src", "shape.ts"), 'export type Shape = "16:9" | "9:16";');
    const source = '// export const SHAPE = "1:1";\r\nexport const LENS_HFOV = 64;\r\n';
    writeFileSync(path, source);
    writeBlockingShape(dir, "9:16");
    const added = readFileSync(path, "utf8");
    assert.ok(added.includes('export const SHAPE: Shape = "9:16";\r\n'));
    assert.ok(added.indexOf("SHAPE: Shape") < added.indexOf("LENS_HFOV"));
    const program = ts.createProgram([path], { noEmit: true, skipLibCheck: true, types: [] });
    assert.deepEqual(ts.getPreEmitDiagnostics(program).map(d => d.messageText), []);
    writeBlockingShape(dir, "16:9");
    assert.equal(readFileSync(path, "utf8"), added.replace('= "9:16"', '= "16:9"'));
    rmSync(join(dir, "src", "shape.ts"));
    writeFileSync(path, source);
    writeBlockingShape(dir, "4:5");
    const legacy = ts.createProgram([path], { noEmit: true, skipLibCheck: true, types: [] });
    assert.deepEqual(ts.getPreEmitDiagnostics(legacy).map(d => d.messageText), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
