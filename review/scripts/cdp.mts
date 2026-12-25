import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
// @ts-expect-error The shared Chrome launcher is JavaScript without declarations.
import { headlessChrome, launchChrome } from "../../core/tools/morphlab-parity/chrome.mjs";
import type { ChangeEvent } from "../src/watch.mts";

export { headlessChrome, launchChrome };
export type FilmEvent = Extract<ChangeEvent, { type: "film" }>;

export async function json<T>(url: string, signal: AbortSignal, body?: unknown, method = body ? "POST" : "GET"): Promise<T> {
  const res = await fetch(url, { method, signal, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw Error(`${method} ${url} (${res.status}): ${await res.text()}`);
  return await res.json() as T;
}

export async function listen(stream: ReadableStream<Uint8Array>, film: (ev: FilmEvent) => void, versions?: () => void) {
  const decoder = new TextDecoder();
  let buffer = "";
  const reader = stream.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop()!;
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const event = JSON.parse(line.slice(5)) as ChangeEvent;
      if (event.type === "error") throw Error("Film build failed: " + event.message);
      if (event.type === "film") film(event);
      if (event.type === "versions") versions?.();
    }
  }
  throw Error("Review event stream closed");
}

export type Chrome = { child: import("node:child_process").ChildProcess; close(): Promise<void> };
type Target = { type: string; url: string; webSocketDebuggerUrl: string };
type ConsoleStep = (step: string, wallMs: number, ms: number) => void;

export async function connect(chrome: Chrome, url: string, stop: AbortController, onStep: ConsoleStep, onConsole?: (line: string) => void) {
  const { signal } = stop;
  const arg = chrome.child.spawnargs.find(a => a.startsWith("--user-data-dir="))!;
  const file = join(arg.slice("--user-data-dir=".length), "DevToolsActivePort");
  let target: Target | undefined;
  while (!target) {
    await sleep(50, undefined, { signal });
    if (!existsSync(file)) continue;
    const port = Number(readFileSync(file, "utf8").split("\n")[0]);
    if (!port) continue;
    const pages = await json<Target[]>(`http://127.0.0.1:${port}/json/list`, signal);
    target = pages.find(p => p.type === "page" && p.url === url);
  }

  const socket = new WebSocket(target.webSocketDebuggerUrl);
  signal.addEventListener("abort", () => socket.close(), { once: true });
  socket.onerror = () => stop.abort(Error("DevTools connection failed"));
  socket.onclose = () => stop.abort(Error("DevTools connection closed"));
  await once(socket, "open", { signal });
  let id = 0;
  // Commands are sequential. Console messages continue during navigation and between commands.
  let failure: ((reason: Error) => void) | undefined;
  let answer: ((value: unknown) => void) | undefined;
  socket.onmessage = e => {
    try {
      const msg = JSON.parse(String(e.data));
      if (msg.method === "Runtime.consoleAPICalled") {
        const line = msg.params.args[0]?.value;
        if (typeof line === "string") onConsole?.(line);
        const match = typeof line === "string" && /^\[timing\] (\S+) ([\d.]+)$/.exec(line);
        if (match) onStep(match[1], msg.params.timestamp, Number(match[2]));
      } else if (msg.id === id && answer) {
        if (msg.error || msg.result.exceptionDetails) failure!(Error(JSON.stringify(msg.error ?? msg.result.exceptionDetails)));
        else answer(msg.result);
        answer = undefined;
      }
    } catch (err) { stop.abort(err); }
  };
  /** One command's whole answer. */
  const call = async <T,>(method: string, params = {}): Promise<T> => {
    signal.throwIfAborted();
    let cancel: () => void;
    try {
      return await new Promise<T>((resolve, reject) => {
        cancel = () => reject(signal.reason);
        signal.addEventListener("abort", cancel, { once: true });
        failure = reject;
        answer = value => resolve(value as T);
        socket.send(JSON.stringify({ id: ++id, method, params }));
      });
    } finally {
      signal.removeEventListener("abort", cancel!);
    }
  };
  /** The value a command answers with, if it has one. */
  const send = async <T,>(method: string, params = {}) =>
    (await call<{ result?: { value: T } }>(method, params)).result?.value as T;
  await send("Runtime.enable");
  const evaluate = <T,>(expression: string) => send<T>("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  return { evaluate, send, call };
}

export async function closeChrome(chrome: Chrome, timeout: number) {
  const timer = new AbortController();
  try {
    await Promise.race([
      chrome.close(),
      sleep(timeout, undefined, { signal: timer.signal }).then(() => {
        chrome.child.kill("SIGKILL");
        throw Error("Timed out closing Chrome");
      }),
    ]);
  } finally {
    timer.abort();
  }
}
