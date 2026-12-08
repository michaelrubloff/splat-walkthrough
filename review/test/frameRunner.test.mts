import { test } from "node:test";
import assert from "node:assert/strict";
import { createFrameRunner } from "../src/page/frameRunner.ts";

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

test("while a draw is pending, further ticks do not start another and drop to the newest frame", async () => {
  const started: number[] = [];
  const runs: Deferred[] = [];
  const runner = createFrameRunner<number>((frame) => {
    started.push(frame);
    const d = deferred();
    runs.push(d);
    return d.promise;
  });

  const p0 = runner.tick(0);
  assert.deepEqual(started, [0]);
  assert.equal(runner.isBusy(), true);

  // Ticks 1, 2, 3 arrive while frame 0 is still running.
  const p1 = runner.tick(1);
  const p2 = runner.tick(2);
  const p3 = runner.tick(3);
  assert.deepEqual(started, [0]);
  assert.equal(runs.length, 1);

  // Dropped ticks resolve to false without hanging.
  assert.equal(await p1, false);
  assert.equal(await p2, false);

  // Resolving frame 0 starts the newest requested frame (3), skipping 1 and 2.
  runs[0].resolve();
  assert.equal(await p0, true);
  assert.deepEqual(started, [0, 3]);
  assert.equal(runs.length, 2);

  runs[1].resolve();
  assert.equal(await p3, true);
  await runner.idle();
  assert.equal(runner.isBusy(), false);
  assert.deepEqual(started, [0, 3]);
});

test("frames are never drawn out of the order requested", async () => {
  const requests = [10, 11, 5, 20, 21, 7, 30];
  const drawnReqIndices: number[] = [];
  const drawnFrames: number[] = [];
  let inFlight = 0;
  let maxConcurrent = 0;
  const runs: Deferred[] = [];

  const runner = createFrameRunner<{ seq: number; frame: number }>((req) => {
    inFlight += 1;
    if (inFlight > maxConcurrent) maxConcurrent = inFlight;
    drawnReqIndices.push(req.seq);
    drawnFrames.push(req.frame);
    const d = deferred();
    runs.push(d);
    return d.promise.finally(() => {
      inFlight -= 1;
    });
  });

  // Burst 1: requests 0..2 while 0 is running -> 2 runs next.
  const p0 = runner.tick({ seq: 0, frame: requests[0] });
  void runner.tick({ seq: 1, frame: requests[1] });
  const p2 = runner.tick({ seq: 2, frame: requests[2] });
  assert.equal(runs.length, 1);

  runs[0].resolve();
  assert.equal(await p0, true);
  assert.equal(runs.length, 2);

  // Burst 2: requests 3..6 while request 2 is running -> 6 runs next.
  void runner.tick({ seq: 3, frame: requests[3] });
  void runner.tick({ seq: 4, frame: requests[4] });
  void runner.tick({ seq: 5, frame: requests[5] });
  const lastPromise = runner.tick({ seq: 6, frame: requests[6] });
  assert.equal(runs.length, 2);

  runs[1].resolve();
  assert.equal(await p2, true);
  assert.equal(runs.length, 3);

  runs[2].resolve();
  assert.equal(await lastPromise, true);
  await runner.idle();

  assert.equal(maxConcurrent, 1);
  assert.deepEqual(drawnReqIndices, [0, 2, 6]);
  assert.deepEqual(drawnFrames, [10, 5, 30]);
  for (let i = 1; i < drawnReqIndices.length; i++) {
    assert.equal(drawnReqIndices[i] > drawnReqIndices[i - 1], true);
  }
});

test("cancelPending drops a queued frame and errors do not wedge later ticks", async () => {
  const started: number[] = [];
  const runs: Deferred[] = [];
  const runner = createFrameRunner<number>((frame) => {
    started.push(frame);
    const d = deferred();
    runs.push(d);
    return d.promise;
  });

  const p0 = runner.tick(1);
  const p1 = runner.tick(2);
  runner.cancelPending();
  assert.equal(await p1, false);

  runs[0].reject(new Error("boom"));
  await assert.rejects(p0, /boom/);
  await runner.idle();
  assert.deepEqual(started, [1]);
  assert.equal(runner.isBusy(), false);

  // A subsequent tick still runs normally.
  const p2 = runner.tick(9);
  assert.deepEqual(started, [1, 9]);
  runs[1].resolve();
  assert.equal(await p2, true);
  await runner.idle();
});
