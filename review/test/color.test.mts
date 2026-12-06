import { test } from "node:test";
import assert from "node:assert/strict";
import type { Background as CoreBackground, Glide as CoreGlide } from "../../core/src/room.ts";
import type { Track } from "../../core/src/track.ts";
import type { Background as FilmBackground, GlideSettings } from "../src/film-types.ts";
import {
  cloneBackground,
  cssOf,
  hexOf,
  literalOf,
  parseBackground,
  sameBackground,
  vecOf,
} from "../src/page/color.ts";
import { createFlipHistory } from "../src/page/backgroundView.ts";

type AssertSame<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
const _backgroundMatchesRoom: AssertSame<FilmBackground, CoreBackground> = true;
const _backgroundMatchesTrack: AssertSame<FilmBackground, NonNullable<Track["background"]>> = true;
const _glideMatchesRoom: AssertSame<GlideSettings, CoreGlide> = true;
void _backgroundMatchesRoom;
void _backgroundMatchesTrack;
void _glideMatchesRoom;

test("hexOf and cssOf", () => {
  assert.equal(hexOf([1, 0, 1]), 0xff00ff);
  assert.equal(cssOf([1, 0.5, 0]), "#ff8000");
});

test("vecOf keeps three decimals", () => {
  assert.deepEqual(vecOf("#ff8000"), [1, 0.502, 0]);
});

test("literalOf writes what blocking.ts holds", () => {
  assert.equal(literalOf(null), "null");
  assert.equal(literalOf({ color: [1, 0.502, 0] }), "{ color: [1, 0.502, 0] }");
  assert.equal(
    literalOf({ sky: { top: [0.25, 0.45, 0.9], low: [0.8, 0.86, 0.95] } }),
    "{ sky: { top: [0.25, 0.45, 0.9], low: [0.8, 0.86, 0.95] } }",
  );
});

test("hexOf clamps out-of-range channels and cssOf pads leading zeros", () => {
  assert.equal(hexOf([-0.5, 0, 2]), 0x0000ff);
  assert.equal(cssOf([0, 0, 0]), "#000000");
  assert.equal(cssOf([0, 0, 1 / 255]), "#000001");
  assert.equal(hexOf([0.5, 0.5, 0.5]), 0x808080);
});

test("vecOf handles uppercase, shorthand, and rejects invalid strings", () => {
  assert.deepEqual(vecOf("#000000"), [0, 0, 0]);
  assert.deepEqual(vecOf("#FFFFFF"), [1, 1, 1]);
  assert.deepEqual(vecOf("#f0f"), [1, 0, 1]);
  assert.throws(() => vecOf("not-a-color"), /invalid hex color/);
});

test("sameBackground, cloneBackground, and parseBackground handle null, color, and sky", () => {
  assert.equal(sameBackground(null, null), true);
  assert.equal(sameBackground(null, { color: [0, 0, 0] }), true);
  assert.equal(sameBackground({ color: [0.5, 0.5, 0.5] }, { color: [0.502, 0.502, 0.502] }), true);
  assert.equal(sameBackground(null, { color: [1, 0, 1] }), false);
  assert.equal(
    sameBackground(
      { sky: { top: [0.2, 0.4, 0.9], low: [0.8, 0.9, 1] } },
      { sky: { top: [0.2, 0.4, 0.9], low: [0.8, 0.9, 1] } },
    ),
    true,
  );
  assert.equal(
    sameBackground({ sky: { top: [0.2, 0.4, 0.9], low: [0.8, 0.9, 1] } }, { color: [0.2, 0.4, 0.9] }),
    false,
  );

  const orig = { color: [1, 0, 1] as [number, number, number] };
  const copy = cloneBackground(orig);
  assert.deepEqual(copy, orig);
  assert.notEqual(copy, orig);

  assert.equal(parseBackground(null), null);
  assert.deepEqual(parseBackground({ color: [1, 0, 1] }), { color: [1, 0, 1] });
  assert.deepEqual(parseBackground({ sky: { top: [0.1, 0.2, 0.3], low: [0.4, 0.5, 0.6] } }), {
    sky: { top: [0.1, 0.2, 0.3], low: [0.4, 0.5, 0.6] },
  });
  assert.equal(parseBackground({ color: [1, NaN, 0] }), undefined);
  assert.equal(parseBackground("bad"), undefined);
});

test("createFlipHistory flips between the last two distinct choices", () => {
  const hist = createFlipHistory(null);
  assert.equal(hist.current(), null);
  assert.equal(hist.flipTarget(), undefined);

  hist.choose({ color: [1, 0, 1] });
  assert.deepEqual(hist.current(), { color: [1, 0, 1] });
  assert.equal(hist.flipTarget(), null);

  // Choosing the same color again preserves the previous choice.
  hist.choose({ color: [1, 0, 1] });
  assert.equal(hist.flipTarget(), null);

  // Flip back to black, then back to magenta.
  const firstFlip = hist.flip();
  assert.equal(firstFlip, null);
  assert.equal(hist.current(), null);
  assert.deepEqual(hist.flipTarget(), { color: [1, 0, 1] });

  const secondFlip = hist.flip();
  assert.deepEqual(secondFlip, { color: [1, 0, 1] });
  assert.deepEqual(hist.current(), { color: [1, 0, 1] });

  // Choosing a third color pairs it with the second.
  hist.choose({ color: [1, 1, 1] });
  assert.deepEqual(hist.flip(), { color: [1, 0, 1] });
  assert.deepEqual(hist.flip(), { color: [1, 1, 1] });
});

test("createFlipHistory treats a continuous color-picker drag as one choice", () => {
  const hist = createFlipHistory(null);
  hist.preview({ color: [0.2, 0, 0] });
  hist.preview({ color: [0.5, 0, 0] });
  hist.commitPreview({ color: [1, 0, 0] });
  assert.deepEqual(hist.current(), { color: [1, 0, 0] });
  assert.equal(hist.flip(), null);
  assert.deepEqual(hist.flip(), { color: [1, 0, 0] });
});

test("createFlipHistory flips between flat colors and sky gradients", () => {
  const sky = { sky: { top: [0.25, 0.45, 0.9] as [number, number, number], low: [0.8, 0.86, 0.95] as [number, number, number] } };
  const hist = createFlipHistory(null);
  hist.choose({ color: [1, 0, 1] });
  hist.choose(sky);
  assert.deepEqual(hist.flip(), { color: [1, 0, 1] });
  assert.deepEqual(hist.flip(), sky);
});
