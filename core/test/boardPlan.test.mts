import assert from "node:assert/strict";
import { test } from "node:test";
import type { BoardItem } from "../src/gfxPlan.ts";
import {
  BOARD_COL_STEP, BOARD_DEFAULTS, BOARD_DOT_FLIP, BOARD_FLAP_STEP, BOARD_JITTER, FLAP_ALPHABET, boardCap, boardCell, boardCheck, boardDelay,
  boardFront, boardGrid, boardLayout, boardSettle, boardSpan, flapChar, flapPose,
} from "../src/kinds/boardPlan.ts";

const limit = { timeout: 10_000 };
const wall: BoardItem = { kind: "board", name: "info", t0: 2, at: { u: 1, v: 2, y: 1.6 }, mount: "wall", normal: { u: 0, v: 1 }, message: ["Open"] };
const hung = (more: Partial<BoardItem> = {}): BoardItem =>
  ({ kind: "board", name: "info", t0: 2, at: { u: 1, v: 2, y: 2.4 }, mount: "hang", hangTo: 3, faceToward: { u: 0, v: 5 }, message: ["Open"], ...more }) as BoardItem;
const board = (design: string, more: Record<string, unknown> = {}) => ({ ...wall, design, ...more }) as BoardItem;

test("the three designs have the brief's default grids; a split-flap board has a row for each line of its message", limit, () => {
  assert.deepEqual(BOARD_DEFAULTS, { flipDot: { cols: 56, rows: 14 }, splitFlap: { cols: 20 }, discWall: { cols: 64, rows: 32 } });
  assert.deepEqual(boardGrid(wall), { design: "flipDot", cols: 56, rows: 14 });
  assert.deepEqual(boardGrid(board("splitFlap")), { design: "splitFlap", cols: 20, rows: 1 }, "one line, one row: no blank rows under it");
  assert.deepEqual(boardGrid(board("splitFlap", { message: ["Gate 7", "On time", "Boarding"] })), { design: "splitFlap", cols: 20, rows: 3 });
  assert.deepEqual(boardGrid(board("splitFlap", { message: ["Gate 7"], rows: 4 })), { design: "splitFlap", cols: 20, rows: 4 }, "rows as given");
  assert.equal(boardGrid(board("splitFlap", { message: [] })).rows, 1, "at least one");
  assert.deepEqual(boardGrid(board("discWall", { cols: 40, rows: 20 })), { design: "discWall", cols: 40, rows: 20 });
  assert.equal(boardGrid(board("flipDot", { message: ["A", "B"] })).rows, 14, "a dot board keeps its dot rows");
});

test("scale grows a board's cells and housing together, its mount staying as deep", limit, () => {
  for (const design of ["flipDot", "splitFlap", "discWall"]) {
    const one = boardSpan(board(design)), two = boardSpan(board(design, { scale: 2 }));
    for (const key of ["w", "h", "depth", "px", "py"] as const) assert.ok(Math.abs(two[key] - 2 * one[key]) < 1e-12, `${design} ${key}`);
    const front = boardFront(design as never), far = boardFront(design as never, 2);
    assert.equal(far.hardware, front.hardware, `${design}: the mount is as deep`);
    assert.ok(Math.abs(far.face - (front.hardware + 2 * (front.face - front.hardware))) < 1e-12, `${design}: the housing twice as deep`);
    assert.ok(far.face - 0.08 > -1e-9, "ruling R9: the front stays at least 0.08 m off the wall");
  }
  assert.deepEqual(boardSpan(board("splitFlap", { scale: 1 })), boardSpan(board("splitFlap")));
  assert.deepEqual(boardSpan(board("splitFlap", { scale: 3 }), 1), boardSpan(board("splitFlap")), "the builder's own scale-1 body");
  for (const scale of [0.2, 9, NaN, "2"]) {
    assert.throws(() => boardCheck(board("splitFlap", { scale })), /board "info": scale must be a number from 0.25 to 8/, String(scale));
  }
  assert.doesNotThrow(() => boardCheck(board("splitFlap", { scale: 4.5 })));
  // the capitals' height the reports judge: a flap's print, or seven dot rows (times the font's magnification), times the scale
  assert.ok(Math.abs(boardCap(board("splitFlap", { scale: 3 })) - 3 * 0.064) < 1e-12);
  assert.ok(Math.abs(boardCap(board("flipDot", { scale: 1.5 })) - 1.5 * 7 * 0.0345) < 1e-12);
  assert.equal(boardCap(board("flipDot", { message: ["shape: heart"] })), 0, "a shape has no capitals");
  assert.ok(boardCap(board("discWall")) > 0.4, "a disc wall's words are as large as it goes");
});

test("a dot flips from 0 when the wave reaches its column to 1 after 0.08 s, and stays", limit, () => {
  const it = board("flipDot", { seed: 7, message: ["HI"] });
  const { bits, cols } = boardLayout(it);
  let checked = 0;
  for (let col = 0; col < cols; col++) for (let row = 0; row < 14; row++) {
    if (!bits![row * cols + col]) continue;
    const d = boardDelay(it, col, row);
    assert.ok(d >= col * BOARD_COL_STEP && d <= col * BOARD_COL_STEP + BOARD_JITTER, `delay ${d} at column ${col}`);
    const at = it.t0 + d;
    assert.equal(boardCell(it, col, row, at - 1e-6), 0, "0 before the wave reaches it");
    assert.equal(boardCell(it, col, row, it.t0 - 5), 0);
    const mid = boardCell(it, col, row, at + BOARD_DOT_FLIP / 2);
    assert.ok(mid > 0 && mid < 1, `mid-flip ${mid}`);
    assert.equal(boardCell(it, col, row, at + BOARD_DOT_FLIP), 1, "1 after its 0.08 s");
    assert.equal(boardCell(it, col, row, at + 30), 1);
    checked++;
  }
  assert.ok(checked > 8, `${checked} dots flipped`);
  // a dot that is not part of the message never moves
  const off = bits!.findIndex(b => !b);
  assert.equal(boardCell(it, off % cols, Math.floor(off / cols), it.t0 + 30), 0);
});

test("the wave runs from left to right and is the same for the same seed only", limit, () => {
  const it = board("flipDot", { seed: 3 });
  const mean = (col: number) => Array.from({ length: 14 }, (_, r) => boardDelay(it, col, r)).reduce((s, v) => s + v, 0) / 14;
  for (let col = 1; col < 56; col++) assert.ok(mean(col) > mean(col - 1) - BOARD_JITTER, `column ${col}`);
  assert.ok(mean(55) > mean(0) + 50 * BOARD_COL_STEP);
  assert.equal(boardDelay(it, 9, 4), boardDelay({ ...it }, 9, 4));
  assert.notEqual(boardDelay(it, 9, 4), boardDelay({ ...it, seed: 4 }, 9, 4));
  assert.equal(boardDelay(it, 9, 4, 3), boardDelay(it, 9, 4), "an explicit seed is the item's");
  assert.notEqual(boardDelay(it, 9, 4, 99), boardDelay(it, 9, 4));
});

test("a flap steps through the alphabet at 0.06 s a step from blank and lands at exactly t0 + delay + steps * 0.06", limit, () => {
  const it = board("splitFlap", { seed: 11, message: ["GATE 7", "NYC"] });
  const { chars, cols } = boardLayout(it);
  assert.equal(FLAP_ALPHABET[0], " ");
  for (const [col, row] of [[0, 0], [1, 0], [5, 0], [0, 1], [2, 1], [9, 0]]) {
    const target = chars![row * cols + col];
    const steps = FLAP_ALPHABET.indexOf(target);
    const start = it.t0 + boardDelay(it, col, row);
    assert.equal(flapChar(it, col, row, start - 1e-6), " ", "blank before its turn");
    assert.equal(flapChar(it, col, row, it.t0 - 4), " ");
    if (steps > 0) {
      assert.equal(flapChar(it, col, row, start + steps * BOARD_FLAP_STEP - 1e-6), FLAP_ALPHABET[steps - 1], `${target}: still a step short`);
      assert.equal(flapChar(it, col, row, start + (steps - 1) * BOARD_FLAP_STEP + 1e-6), FLAP_ALPHABET[steps - 1]);
    }
    assert.equal(flapChar(it, col, row, start + steps * BOARD_FLAP_STEP), target, `${target} lands on time`);
    assert.equal(flapChar(it, col, row, start + steps * BOARD_FLAP_STEP + 20), target);
    // between two steps the characters read in order
    if (steps > 2) {
      const seen = [0, 1, 2].map(k => flapChar(it, col, row, start + (k + 0.5) * BOARD_FLAP_STEP));
      assert.deepEqual(seen, [FLAP_ALPHABET[0], FLAP_ALPHABET[1], FLAP_ALPHABET[2]]);
    }
  }
  assert.equal(boardCell(it, 0, 0, it.t0 - 1), 0);
  assert.equal(boardCell(it, 0, 0, it.t0 + 60), 1, "a flap's progress ends at 1");
});

test("a falling flap shows the old top, the new bottom and the new top behind it", limit, () => {
  const it = board("splitFlap", { seed: 2, message: ["C"] });
  const start = it.t0 + boardDelay(it, 0, 0);
  const idle = flapPose(it, 0, 0, start - 1);
  assert.deepEqual(idle, { shown: " ", next: " ", fall: 0 });
  const mid = flapPose(it, 0, 0, start + 0.5 * BOARD_FLAP_STEP + 0 * BOARD_FLAP_STEP);
  assert.deepEqual([mid.shown, mid.next], [" ", "A"]);
  assert.ok(Math.abs(mid.fall - 0.5) < 1e-9, `${mid.fall}`);
  const done = flapPose(it, 0, 0, start + 3 * BOARD_FLAP_STEP);
  assert.deepEqual(done, { shown: "C", next: "C", fall: 0 });
  assert.equal(flapChar(it, 0, 0, start + 3 * BOARD_FLAP_STEP), "C");
});

test("a stuck dot or flap never moves, on a seeded side or character", limit, () => {
  const dots = board("flipDot", { seed: 5, message: ["HI"] });
  const { cols } = boardLayout(dots);
  const stuck = Array.from({ length: cols * 14 }, (_, i) => i % 9 === 0);
  const seen = new Set<number>();
  for (let i = 0; i < stuck.length; i += 9) {
    const [col, row] = [i % cols, Math.floor(i / cols)];
    const values = [-3, 0, 2.1, 2.5, 4, 40].map(dt => boardCell(dots, col, row, dots.t0 + dt, { stuck }));
    assert.equal(new Set(values).size, 1, `stuck dot ${i} moved: ${values}`);
    assert.ok(values[0] === 0 || values[0] === 1);
    seen.add(values[0]);
  }
  assert.equal(seen.size, 2, "some stuck on each side");
  assert.equal(boardCell(dots, 1, 0, dots.t0 - 1, { stuck }), boardCell(dots, 1, 0, dots.t0 - 1, { stuck: undefined }), "an unstuck one is unchanged");
  const flaps = board("splitFlap", { seed: 5, message: ["ABC"] });
  const fstuck = Array.from({ length: 80 }, (_, i) => i === 1);
  const letters = new Set([-1, 0, 1, 2, 5, 30].map(dt => flapChar(flaps, 1, 0, flaps.t0 + dt, { stuck: fstuck })));
  assert.equal(letters.size, 1);
  assert.notEqual([...letters][0], " ", "a stuck flap shows a character, not a gap");
  assert.equal(flapChar(flaps, 0, 0, flaps.t0 + 60, { stuck: fstuck }), "A");
});

test("a board's state is a pure function of time and the item", limit, () => {
  const it = board("discWall", { seed: 9, message: ["shape: heart"] });
  const probe = (t: number) => Array.from({ length: 40 }, (_, i) => boardCell(it, (i * 7) % 64, (i * 3) % 32, t));
  const first = probe(3);
  probe(9); probe(0); probe(2.2);
  assert.deepEqual(probe(3), first);
  const flap = board("splitFlap", { seed: 9 });
  const read = (t: number) => [0, 1, 2, 3].map(c => flapChar(flap, c, 0, t)).join("");
  const a = read(3);
  read(1); read(30);
  assert.equal(read(3), a);
});

test("an overlong line fails with the board's name, the line and the number that fit", limit, () => {
  assert.throws(() => boardCheck(board("splitFlap", { name: "gates", message: ["Gate A", "A line that is much too long"] })),
    { message: 'board "gates": line 2 has 28 characters, the board fits 20' });
  assert.throws(() => boardCheck(board("splitFlap", { name: "gates", cols: 6, message: ["Seven c"] })),
    { message: 'board "gates": line 1 has 7 characters, the board fits 6' });
  // a dot board fits a character in six columns, less the gap after the last: 56 columns hold nine
  assert.throws(() => boardCheck(board("flipDot", { name: "bus", message: ["TEN CHARS!"] })),
    { message: 'board "bus": line 1 has 10 characters, the board fits 9' });
  assert.doesNotThrow(() => boardCheck(board("flipDot", { message: ["NINE CHAR"] })));
  assert.doesNotThrow(() => boardCheck(board("discWall", { message: ["TEN CHARS!"] })));
});

test("a bad message or setting names the board and says what to do", limit, () => {
  const bad = (more: Record<string, unknown>, text: RegExp) => assert.throws(() => boardCheck(board("flipDot", { name: "bus", ...more })), text);
  bad({ message: [] }, /^Error: board "bus": message needs at least one line of text|board "bus": message needs/);
  bad({ message: ["  "] }, /board "bus": message needs/);
  bad({ message: "HI" }, /board "bus": message must be a list of lines/);
  bad({ message: ["café"] }, /board "bus": line 1 has "é", which the lettering does not have/);
  bad({ cols: 3 }, /board "bus": cols must be a whole number from 4 to 128, not 3/);
  bad({ rows: 2.5 }, /board "bus": rows must be a whole number from 1 to 64, not 2.5/);
  bad({ message: ["A", "B", "C"] }, /board "bus": 3 lines need 21 rows, the board has 14/);
  bad({ message: ["shape: cube"] }, /board "bus": shape must be one of heart, star, ring, diamond, arrow/);
  bad({ message: ["shape: heart", "X"] }, /board "bus": a shape stands alone: give one line/);
  assert.throws(() => boardCheck(board("splitFlap", { name: "gates", message: ["shape: heart"] })),
    /board "gates": a split-flap board shows letters, not a shape/);
  assert.throws(() => boardCheck({ ...wall, name: "w", normal: { u: 0, v: 0 } } as BoardItem), /board "w": normal must be a direction out of the wall/);
  assert.throws(() => boardCheck(hung({ name: "h", hangTo: 2.4 })), /board "h": hangTo 2.4 must be above the board's top edge \(at.y 2.4\)/);
  assert.throws(() => boardCheck({ ...wall, name: "m", mount: "ceiling" } as unknown as BoardItem), /board "m": mount must be "wall" or "hang"/);
});

test("text is set in the 5 x 7 font, centered; a second line stacks under it; a shape fills the grid", limit, () => {
  const lit = (l: ReturnType<typeof boardLayout>) => l.bits!.flatMap((b, i) => b ? [[i % l.cols, Math.floor(i / l.cols)]] : []);
  const one = boardLayout(board("flipDot", { message: ["I"] }));
  assert.equal(one.scale, 1);
  const cells = lit(one);
  assert.equal(cells.length, 15, "the font's I is 5 + 5 + five stems of 1");
  const xs = cells.map(c => c[0]), ys = cells.map(c => c[1]);
  assert.deepEqual([Math.min(...xs), Math.max(...xs)], [25, 29], "centered in 56 columns");
  assert.deepEqual([Math.min(...ys), Math.max(...ys)], [3, 9], "centered in 14 rows");
  // two lines fit 14 rows with no gap between them, seven rows each
  const two = boardLayout(board("flipDot", { message: ["I", "I"] }));
  assert.deepEqual([Math.min(...lit(two).map(c => c[1])), Math.max(...lit(two).map(c => c[1]))], [0, 13]);
  // the bigger board sets the same letters larger, as large as the grid allows
  const big = boardLayout(board("discWall", { message: ["I"] }));
  assert.equal(big.scale, 4, "32 rows hold four times seven, with room");
  assert.equal(lit(big).length, 15 * 16);
  const wide = boardLayout(board("discWall", { message: ["OPEN SESAM"] }));
  assert.equal(wide.scale, 1, "ten letters take the 64 columns at scale one");
  const three = boardLayout(board("discWall", { message: ["OPEN"] }));
  assert.equal(three.scale, 2, "four letters at scale two take 46 columns; scale three would need 68");
  // a shape fills the grid, mirrored left to right
  const heart = boardLayout(board("discWall", { message: ["shape: heart"] }));
  const on = lit(heart);
  assert.ok(on.length > 400 && on.length < 1500, `${on.length}`);
  for (const [x, y] of on) assert.ok(heart.bits![y * 64 + (63 - x)], `mirror of ${x},${y}`);
  for (const shape of ["star", "ring", "diamond", "arrow"]) assert.ok(lit(boardLayout(board("discWall", { message: [`shape: ${shape}`] }))).length > 150, shape);
});

test("a flap board lays its lines out in rows, left aligned, and numbers each character's steps", limit, () => {
  const l = boardLayout(board("splitFlap", { message: ["ny", "1 b"] }));
  assert.equal(l.cols * l.rows, 40, "a row for each line");
  assert.deepEqual([l.chars![0], l.chars![1], l.chars![2], l.chars![20], l.chars![21], l.chars![22]], ["N", "Y", " ", "1", " ", "B"]);
  assert.equal(l.steps![0], FLAP_ALPHABET.indexOf("N"));
  assert.equal(l.steps![2], 0);
  assert.equal(FLAP_ALPHABET.length, new Set(FLAP_ALPHABET).size);
});

test("a board is sized from its grid and stands on mounts that bridge to the wall", limit, () => {
  for (const [design, w, h] of [["flipDot", 2.0, 0.55], ["splitFlap", 1.4, 0.16], ["discWall", 4.2, 2.1]] as const) {
    const span = boardSpan(board(design)); // a one-line split-flap board is one row high
    assert.ok(Math.abs(span.w - w) < 0.1 && Math.abs(span.h - h) < 0.1, `${design} ${span.w} x ${span.h}`);
    const front = boardFront(design);
    assert.ok(front.face >= 0.08, `${design}: front at ${front.face} m`);
    assert.ok(front.hardware >= 0.03 && front.hardware < front.face);
  }
  const small = boardSpan(board("flipDot", { cols: 28, rows: 7, message: ["HI"] }));
  assert.ok(small.w < boardSpan(board("flipDot")).w / 1.9);
});

test("a board settles when its last dot or flap lands", limit, () => {
  for (const [design, message] of [["flipDot", ["HELLO"]], ["splitFlap", ["WEST 7", "9 ZZ"]], ["discWall", ["shape: star"]]] as const) {
    const it = board(design, { seed: 21, message: [...message] });
    const { cols, rows } = boardGrid(it);
    const settle = boardSettle(it);
    let latest = 0;
    const layout = boardLayout(it);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const end = design === "splitFlap" ? boardDelay(it, c, r) + layout.steps![i] * BOARD_FLAP_STEP
        : layout.bits![i] ? boardDelay(it, c, r) + BOARD_DOT_FLIP : 0;
      latest = Math.max(latest, end);
    }
    assert.ok(settle >= latest - 1e-9, `${design}: settles ${settle}, last lands ${latest}`);
    assert.ok(settle < latest + 0.5, `${design}: not far past the last one (${settle} vs ${latest})`);
  }
});
