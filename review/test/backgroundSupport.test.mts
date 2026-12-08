import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { detectBackgroundSupport } from "../src/film.mts";
import {
  backgroundControlState,
  FLAT_ONLY_REASON,
  NO_BACKGROUND_LINE_REASON,
} from "../src/page/backgroundView.ts";

const makeProject = (files: Record<string, string>): string => {
  const dir = mkdtempSync(join(tmpdir(), "review-bg-support-"));
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
  return dir;
};

test("detectBackgroundSupport enables sky and save on a new Radix project", { timeout: 15_000 }, () => {
  const dir = makeProject({
    "src/phone.ts": 'export const ENGINE_KIND = "radix";\nlet bgSky;\n',
    "src/glow.tsl.ts": "export function createSkyQuad() {}\n",
    "src/fxlib.ts": "export function createFx() {}\n",
    "src/blocking.ts": "export const BACKGROUND: Background | null = null;\n",
  });
  try {
    assert.deepEqual(detectBackgroundSupport(dir), { sky: true, background: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("detectBackgroundSupport enables sky on a Radix project whose blocking.ts predates BACKGROUND", { timeout: 15_000 }, () => {
  const dir = makeProject({
    "src/phone.ts": 'export const ENGINE_KIND = "radix";\nlet bgSky;\n',
    "src/glow.tsl.ts": "export function createSkyQuad() {}\n",
    "src/fxlib.ts": "export function createFx() {}\n",
    "src/blocking.ts": "export const SHAPE = '16:9';\n",
  });
  try {
    assert.deepEqual(detectBackgroundSupport(dir), { sky: true, background: false });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("detectBackgroundSupport handles Spark projects with and without skies or BACKGROUND", { timeout: 15_000 }, () => {
  const sparkFull = makeProject({
    "src/phone.ts": "let bgSky;\n",
    "src/fxlib.ts": "export const createSkyQuad = () => {};\n",
    "src/blocking.ts": "export const BACKGROUND = null;\n",
  });
  const sparkSkyOnly = makeProject({
    "src/phone.ts": "let bgSky;\n",
    "src/fxlib.ts": "export const createSkyQuad = () => {};\n",
    "src/blocking.ts": "// export const BACKGROUND = null;\n",
  });
  const sparkOld = makeProject({
    "src/phone.ts": "export const getEngine = async () => ({});\n",
    "src/fxlib.ts": "export const createFx = () => {};\n",
    "src/blocking.ts": "export const SHAPE = '16:9';\n",
  });
  const sparkWithStrayGlow = makeProject({
    "src/phone.ts": "let bgSky;\n",
    "src/glow.tsl.ts": "export function createSkyQuad() {}\n",
    "src/fxlib.ts": "export const createFx = () => {};\n",
    "src/blocking.ts": "export const BACKGROUND = null;\n",
  });
  try {
    assert.deepEqual(detectBackgroundSupport(sparkFull), { sky: true, background: true });
    assert.deepEqual(detectBackgroundSupport(sparkSkyOnly), { sky: true, background: false });
    assert.deepEqual(detectBackgroundSupport(sparkOld), { sky: false, background: false });
    // A Spark project reads createSkyQuad from fxlib.ts, not glow.tsl.ts.
    assert.deepEqual(detectBackgroundSupport(sparkWithStrayGlow), { sky: false, background: false });
  } finally {
    for (const d of [sparkFull, sparkSkyOnly, sparkOld, sparkWithStrayGlow]) {
      rmSync(d, { recursive: true, force: true });
    }
  }
});

test("backgroundControlState enables sky controls without flat-only text whenever sky is supported", { timeout: 15_000 }, () => {
  const full = backgroundControlState({
    ready: true,
    supportsSky: true,
    supportsBackground: true,
    supportKnown: true,
    saving: false,
    noting: false,
  });
  assert.equal(full.skyEnabled, true);
  assert.equal(full.saveEnabled, true);
  assert.equal(full.reason, null);

  const skyOnly = backgroundControlState({
    ready: true,
    supportsSky: true,
    supportsBackground: false,
    supportKnown: true,
    saving: false,
    noting: false,
  });
  assert.equal(skyOnly.skyEnabled, true);
  assert.equal(skyOnly.saveEnabled, false);
  assert.equal(skyOnly.saveTitle, NO_BACKGROUND_LINE_REASON);
  assert.equal(skyOnly.reason, null);

  const flatOnly = backgroundControlState({
    ready: true,
    supportsSky: false,
    supportsBackground: false,
    supportKnown: true,
    saving: false,
    noting: false,
  });
  assert.equal(flatOnly.skyEnabled, false);
  assert.equal(flatOnly.saveEnabled, false);
  assert.equal(flatOnly.skyTitle, FLAT_ONLY_REASON);
  assert.equal(flatOnly.saveTitle, FLAT_ONLY_REASON);
  assert.equal(flatOnly.reason, FLAT_ONLY_REASON);
});
