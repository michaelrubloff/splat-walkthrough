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
