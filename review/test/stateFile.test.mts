import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readLiveState, removeState, stateFilePath, writeState, type WindowState } from "../src/stateFile.mts";
import { SLOW } from "./helpers.mts";

const T = SLOW;

function tmp() {
  const dir = mkdtempSync(join(tmpdir(), "review-state-"));
  return { dir, done: () => rmSync(dir, { recursive: true, force: true }) };
}

const deadPid = async (): Promise<number> => {
  const child = spawn(process.execPath, ["-e", ""]);
  const pid = child.pid!;
  await new Promise((r) => child.once("exit", r));
  return pid;
};

const state = (dir: string, over: Partial<WindowState> = {}): WindowState => ({
  port: 1, pid: process.pid, startedAt: new Date().toISOString(), projectDir: dir, api: 1, ...over,
});

test("writeState puts the file in review/out and removeState takes it away", T, () => {
  const { dir, done } = tmp();
  try {
    const s = state(dir);
    writeState(dir, s);
    assert.equal(stateFilePath(dir), join(dir, "review", "out", "window.json"));
    assert.deepEqual(JSON.parse(readFileSync(stateFilePath(dir), "utf8")), s);
    removeState(dir, { pid: s.pid + 1, port: s.port });
    assert.ok(existsSync(stateFilePath(dir)), "another window's file is left alone");
    removeState(dir);
    assert.ok(!existsSync(stateFilePath(dir)));
    removeState(dir);
  } finally {
    done();
  }
});

test("readLiveState is null for a missing, damaged or dead-pid file", T, async () => {
  const { dir, done } = tmp();
  try {
    assert.equal(await readLiveState(dir), null);
    mkdirSync(join(dir, "review", "out"), { recursive: true });
    writeFileSync(stateFilePath(dir), "{not json");
    assert.equal(await readLiveState(dir), null);
    writeState(dir, state(dir, { pid: await deadPid() }));
    assert.equal(await readLiveState(dir), null);
  } finally {
    done();
  }
});

test("readLiveState needs hello to agree: a live pid on a dead port or another project is not a window", T, async () => {
  const { dir, done } = tmp();
  const hello: { body: unknown } = { body: {} };
  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(hello.body));
  });
  try {
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    const s = state(dir, { port });
    writeState(dir, s);
    hello.body = { ...s, projectDir: join(dir, "other") };
    assert.equal(await readLiveState(dir), null, "hello names another project");
    hello.body = { ...s, pid: s.pid + 1 };
    assert.equal(await readLiveState(dir), null, "hello names another process");
    hello.body = { ...s, startedAt: "1970-01-01T00:00:00.000Z" };
    assert.equal(await readLiveState(dir), null, "the pid and port were reused by a different window");
    hello.body = s;
    assert.deepEqual(await readLiveState(dir), s);
    await new Promise((r) => server.close(r));
    assert.equal(await readLiveState(dir), null, "nothing is listening");
  } finally {
    server.closeAllConnections();
    server.close();
    done();
  }
});
