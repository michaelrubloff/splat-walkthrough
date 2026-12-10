import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Vec3 } from "./film-types.ts";
import type { Note } from "./notesFormat.ts";

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export const isFiniteNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export const isVec3 = (v: unknown): v is Vec3 =>
  Array.isArray(v) && v.length === 3 && v.every((x) => isFiniteNum(x));

export const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");

export const checkWhere = (v: unknown, prefix: string): Note["where"] => {
  if (
    !isRecord(v) ||
    !isFiniteNum(v.u) ||
    !isFiniteNum(v.v) ||
    !isFiniteNum(v.y) ||
    !isFiniteNum(v.place) ||
    !isVec3(v.world)
  ) {
    throw new Error(`${prefix}.where must have finite u, v, y, place and world [x, y, z]`);
  }
  return {
    u: v.u,
    v: v.v,
    y: v.y,
    place: v.place,
    world: [v.world[0], v.world[1], v.world[2]],
  };
};

export const checkPoint = (v: unknown, prefix: string): Note["point"] => {
  if (v === null) return null;
  if (
    !isRecord(v) ||
    !isFiniteNum(v.u) ||
    !isFiniteNum(v.v) ||
    !isFiniteNum(v.y) ||
    !isVec3(v.world) ||
    (v.dist !== undefined && !isFiniteNum(v.dist))
  ) {
    throw new Error(
      `${prefix}.point must be null or have finite u, v, y, world [x, y, z] and optional finite dist`,
    );
  }
  return {
    u: v.u,
    v: v.v,
    y: v.y,
    world: [v.world[0], v.world[1], v.world[2]],
    ...(v.dist !== undefined ? { dist: v.dist } : {}),
  };
};

export const checkActive = (v: unknown, prefix: string): Note["active"] => {
  if (
    !isRecord(v) ||
    !(v.walk === null || typeof v.walk === "string") ||
    !isStringArray(v.effects) ||
    !isStringArray(v.graphics) ||
    !isFiniteNum(v.speed)
  ) {
    throw new Error(`${prefix}.active must have walk, effects, graphics and finite speed`);
  }
  return {
    walk: v.walk,
    effects: [...v.effects],
    graphics: [...v.graphics],
    speed: v.speed,
  };
};

const LOCK_TIMEOUT_MS = 2000;
const STALE_LOCK_MS = 10_000;
const sleepBuf = new Int32Array(new SharedArrayBuffer(4));

const sleepSync = (ms: number): void => {
  Atomics.wait(sleepBuf, 0, 0, ms);
};

const isRetryableFsError = (err: unknown): boolean => {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code === "EEXIST" || code === "EPERM" || code === "EACCES" || code === "EBUSY";
};

const tryAcquireLock = (lockPath: string): boolean => {
  try {
    const fd = openSync(lockPath, "wx");
    try {
      writeSync(fd, `${process.pid}\n`);
    } finally {
      closeSync(fd);
    }
    return true;
  } catch (err) {
    if (isRetryableFsError(err)) {
      return false;
    }
    throw err;
  }
};

const isStaleLock = (lockPath: string): boolean => {
  let mtimeMs: number;
  let content: string;
  try {
    mtimeMs = statSync(lockPath).mtimeMs;
    content = readFileSync(lockPath, "utf8").trim();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT") return true;
    return false;
  }
  if (Date.now() - mtimeMs > STALE_LOCK_MS) {
    return true;
  }
  if (/^\d+$/.test(content)) {
    const pid = Number(content);
    if (pid > 0) {
      try {
        process.kill(pid, 0);
        return false;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | null)?.code;
        return code === "ESRCH";
      }
    }
  }
  return false;
};

const withFileLock = <T,>(reviewDir: string, lockPath: string, busyMsg: string, fn: () => T): T => {
  mkdirSync(reviewDir, { recursive: true });
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let acquired = false;
  while (true) {
    if (tryAcquireLock(lockPath)) {
      acquired = true;
      break;
    }
    if (Date.now() >= deadline) {
      break;
    }
    sleepSync(5 + Math.floor(Math.random() * 10));
  }
  if (!acquired) {
    if (isStaleLock(lockPath)) {
      rmSync(lockPath, { force: true });
      acquired = tryAcquireLock(lockPath);
    }
    if (!acquired) {
      throw new Error(busyMsg);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lockPath, { force: true });
  }
};

export type ReviewStoreConfig = {
  fileName: string;
  lockName: string;
  format: string;
  listKey: string;
  noun: string;
};

export type StoreDoc<Item extends { id: number }> = {
  nextId: number;
  items: Item[];
  root: string;
  reviewDir: string;
};

export const createReviewStore = <Item extends { id: number }>(config: ReviewStoreConfig) => {
  const { fileName, lockName, format, listKey, noun } = config;
  const busyMsg = `another process is writing review/${fileName}; if none is, delete review/${lockName}`;
  const damagedMsg = `review/${fileName} is damaged: fix it or move it away`;
  const invalidMsg = `review/${fileName} is not a ${noun} file: fix it or move it away`;

  const paths = (projectDir: string) => {
    const root = resolve(projectDir);
    const reviewDir = join(root, "review");
    return {
      root,
      reviewDir,
      filePath: join(reviewDir, fileName),
      lockPath: join(reviewDir, lockName),
    };
  };

  const readDoc = (filePath: string): { nextId: number; items: Item[] } => {
    const deadline = Date.now() + 500;
    let text: string;
    while (true) {
      try {
        text = readFileSync(filePath, "utf8");
        break;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | null)?.code;
        if (code === "ENOENT") {
          return { nextId: 1, items: [] };
        }
        if ((code === "EPERM" || code === "EACCES" || code === "EBUSY") && Date.now() < deadline) {
          sleepSync(10);
          continue;
        }
        throw err;
      }
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text.replace(/^\uFEFF/, ""));
    } catch {
      throw new Error(damagedMsg);
    }
    if (!isRecord(parsed)) {
      throw new Error(invalidMsg);
    }
    const rawList = parsed[listKey];
    if (parsed.format !== format || parsed.version !== 1 || !Array.isArray(rawList)) {
      throw new Error(invalidMsg);
    }
    for (const item of rawList) {
      if (!isRecord(item) || !isFiniteNum(item.id)) {
        throw new Error(invalidMsg);
      }
    }
    const items = rawList as Item[];
    const maxId = items.reduce((m, x) => Math.max(m, x.id), 0);
    const nextId =
      typeof parsed.nextId === "number" && Number.isInteger(parsed.nextId) && parsed.nextId > maxId
        ? parsed.nextId
        : maxId + 1;
    return { nextId, items };
  };

  const writeDoc = (filePath: string, doc: { nextId: number; items: Item[] }): void => {
    mkdirSync(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
    const serialized = {
      format,
      version: 1 as const,
      nextId: doc.nextId,
      [listKey]: doc.items,
    };
    try {
      writeFileSync(tmp, `${JSON.stringify(serialized, null, 2)}\n`, "utf8");
      const deadline = Date.now() + 500;
      while (true) {
        try {
          renameSync(tmp, filePath);
          break;
        } catch (err) {
          const code = (err as NodeJS.ErrnoException | null)?.code;
          if ((code === "EPERM" || code === "EACCES" || code === "EBUSY") && Date.now() < deadline) {
            sleepSync(10);
            continue;
          }
          throw err;
        }
      }
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
  };

  const withLock = <T,>(projectDir: string, fn: () => T): T => {
    const { reviewDir, lockPath } = paths(projectDir);
    return withFileLock(reviewDir, lockPath, busyMsg, fn);
  };

  const load = (projectDir: string): Item[] => {
    const { filePath } = paths(projectDir);
    return readDoc(filePath).items;
  };

  const mutate = <T,>(
    projectDir: string,
    fn: (doc: StoreDoc<Item>) => { save: boolean; value: T },
  ): T => {
    const { root, reviewDir, filePath, lockPath } = paths(projectDir);
    return withFileLock(reviewDir, lockPath, busyMsg, () => {
      const state = readDoc(filePath);
      const doc: StoreDoc<Item> = { ...state, root, reviewDir };
      const res = fn(doc);
      if (res.save) {
        writeDoc(filePath, { nextId: doc.nextId, items: doc.items });
      }
      return res.value;
    });
  };

  return { withLock, load, mutate };
};
