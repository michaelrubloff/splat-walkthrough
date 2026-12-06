import { test } from "node:test";
import assert from "node:assert/strict";
import { createPlayer } from "../src/page/player.ts";

const clock = () => {
  let t = 0;
  return {
    now: () => t,
    add: (ms: number) => {
      t += ms;
    },
  };
};

test("plays at the film's rate from where it was", () => {
  const c = clock();
  const p = createPlayer({ fps: 30, frames: 300, now: c.now });
  p.seek(10);
  p.play();
  c.add(1000);
  assert.equal(p.tick(), 40);
});

test("stops on the last frame without a loop", () => {
  const c = clock();
  const p = createPlayer({ fps: 30, frames: 300, now: c.now });
  p.seek(290);
  p.play();
  c.add(1000);
  assert.equal(p.tick(), 299);
  assert.equal(p.state().playing, false);
});

test("a loop wraps, both ends included", () => {
  const c = clock();
  const p = createPlayer({ fps: 30, frames: 300, now: c.now });
  p.setLoop(100, 129);
  p.seek(100);
  p.play();
  c.add(500);
  assert.equal(p.tick(), 115);
  c.add(500);
  assert.equal(p.tick(), 100);
  assert.equal(p.state().playing, true);
});

test("play outside the loop jumps to its start; seek never moves time while paused", () => {
  const c = clock();
  const p = createPlayer({ fps: 30, frames: 300, now: c.now });
  p.setLoop(100, 129);
  p.seek(5);
  p.play();
  assert.equal(p.tick(), 100);
  p.pause();
  c.add(5000);
  assert.equal(p.tick(), 100);
});

test("a shorter film clamps the frame and the loop, and drops a loop that is wholly past the end", () => {
  const c = clock();
  const p = createPlayer({ fps: 30, frames: 300, now: c.now });
  p.setLoop(200, 280);
  p.seek(290);
  p.setFrames(250);
  assert.deepEqual(p.state(), { frame: 249, playing: false, loop: [200, 249] });
  p.setFrames(150);
  assert.deepEqual(p.state(), { frame: 149, playing: false, loop: null });
});

test("setLoop orders its ends and refuses a range outside the film", () => {
  const p = createPlayer({ fps: 30, frames: 300, now: () => 0 });
  p.setLoop(50, 20);
  assert.deepEqual(p.state().loop, [20, 50]);
  p.setLoop(-5, 900);
  assert.deepEqual(p.state().loop, [0, 299]);
});

test("setLoop ignores a range wholly outside the film", () => {
  const p = createPlayer({ fps: 30, frames: 300, now: () => 0 });
  p.setLoop(400, 500);
  assert.equal(p.state().loop, null);
  p.setLoop(-20, -1);
  assert.equal(p.state().loop, null);
});

test("pause freezes at the current frame and clearLoop lets playback finish", () => {
  const c = clock();
  const p = createPlayer({ fps: 30, frames: 300, now: c.now });
  p.setLoop(280, 290);
  p.seek(280);
  p.play();
  c.add(200);
  p.pause();
  assert.deepEqual(p.state(), { frame: 286, playing: false, loop: [280, 290] });
  c.add(5000);
  assert.equal(p.tick(), 286);
  p.clearLoop();
  assert.equal(p.state().loop, null);
  p.play();
  c.add(1000);
  assert.equal(p.tick(), 299);
  assert.equal(p.state().playing, false);
});
