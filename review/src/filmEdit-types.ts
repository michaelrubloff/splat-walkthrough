export type FilmFile = "src/blocking.ts" | "src/gfxItems.ts" | "src/scene.json";
export type FilmSources = Partial<Record<FilmFile, string>>;
export type EntryRef =
  | { list: "EFFECTS" | "LOOKS" | "LEANS" | "PORTAL_KEYS"; index: number }
  | { list: "GFX"; index: number; name: string }
  | { list: "SCENE"; key: "theme" };
export type JsonValue = null | boolean | number | string | JsonValue[] | { [k: string]: JsonValue };
export type EditOp =
  | { op: "set"; ref: EntryRef; path: (string | number)[]; value: JsonValue }
  | { op: "unset"; ref: EntryRef; path: (string | number)[] }
  | { op: "delete"; ref: EntryRef };
/** A number of the walk itself. Only the exchange import (exchange.mts) sets these: the window's routes take an EntryRef. */
export type WalkRef = { list: "PATH"; index: number } | { list: "SUBJ"; name: string };
export type WalkOp =
  | { op: "set"; ref: Extract<WalkRef, { list: "PATH" }>; path: ["u" | "v" | "dwell" | "speed"]; value: number }
  | { op: "set"; ref: Extract<WalkRef, { list: "SUBJ" }>; path: ["u" | "v" | "y"]; value: number };
