import { test } from "node:test";
import assert from "node:assert/strict";
import { createSortLoop } from "../src/page/sortLoop.ts";

type Deferred = {
  promise: Promise<void>;
  resolve: () => void;
  reject: (err: Error) => void;
};

const deferred = (): Deferred => {
  let resolve!: () => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const clock = () => {
  let t = 0;
  return {
    now: () => t,
    add: (ms: number) => {
      t += ms;
    },
  };
};

test("a second kick while one is in flight starts nothing; after it resolves the next kick starts one", async () => {
  const c = clock();
  const runs: Deferred[] = [];
  const loop = createSortLoop(() => {
    const d = deferred();
    runs.push(d);
    return d.promise;
  }, c.now);

  assert.equal(loop.kick(), true);
  assert.equal(runs.length, 1);

  assert.equal(loop.kick(), false);
  assert.equal(loop.kick(), false);
  assert.equal(runs.length, 1);

  c.add(40);
  runs[0].resolve();
  await loop.idle();

  assert.equal(loop.perSecond(c.now()), 1);
  assert.equal(loop.kick(), true);
  assert.equal(runs.length, 2);

  c.add(40);
  runs[1].resolve();
  await loop.idle();
  assert.equal(loop.perSecond(c.now()), 2);
});

test("a rejected update does not stop the loop, and error is reported only if it repeats", async () => {
  const c = clock();
  const runs: Deferred[] = [];
  const loop = createSortLoop(() => {
    const d = deferred();
    runs.push(d);
    return d.promise;
  }, c.now);

  assert.equal(loop.kick(), true);
  runs[0].reject(new Error("transient sort glitch"));
  await loop.idle();

  assert.equal(loop.repeatedError(), null);
  assert.equal(loop.perSecond(c.now()), 0);

  // Second consecutive failure reports the error, still does not stop the loop.
  assert.equal(loop.kick(), true);
  runs[1].reject(new Error("sort worker crashed"));
  await loop.idle();

  assert.equal(loop.repeatedError(), "sort worker crashed");
  assert.equal(loop.perSecond(c.now()), 0);

  // A subsequent success clears the repeated error and counts toward perSecond.
  assert.equal(loop.kick(), true);
  c.add(50);
  runs[2].resolve();
  await loop.idle();

  assert.equal(loop.repeatedError(), null);
  assert.equal(loop.perSecond(c.now()), 1);
});

test("idle() resolves immediately when idle and only after settlement when an update is in flight", async () => {
  const runs: Deferred[] = [];
  const loop = createSortLoop(() => {
    const d = deferred();
    runs.push(d);
    return d.promise;
  }, () => 0);

  // Resolves right away when nothing is in flight.
  await loop.idle();

  loop.kick();
  let settled = false;
  const wait = loop.idle().then(() => {
    settled = true;
  });

  await Promise.resolve();
  await Promise.resolve();
  assert.equal(settled, false);

  runs[0].resolve();
  await wait;
  assert.equal(settled, true);
});

test("perSecond() drops completions older than one second", async () => {
  const c = clock();
  const loop = createSortLoop(async () => undefined, c.now);

  c.add(100);
  loop.kick();
  await loop.idle();
  c.add(400);
  loop.kick();
  await loop.idle();
  assert.equal(loop.perSecond(500), 2);
  assert.equal(loop.perSecond(1100), 2);
  assert.equal(loop.perSecond(1101), 1);
  assert.equal(loop.perSecond(1501), 0);
});
