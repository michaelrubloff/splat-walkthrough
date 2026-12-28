// The inspector: the settings of the selected timeline block, and the edits they make.
// `fieldsFor` and `fieldOps` are pure (the page only builds ops; the server writes them). Types only from node modules.
import { validWeatherValue, WEATHER_FIELDS, type WeatherField } from "../../../core/src/weatherFields.ts";
import { cssOf, vecOf } from "./color.ts";
import { THEME_WORDS } from "../../../core/src/themes.ts";
import type { FxItem } from "../../../core/src/track.ts";
import type { EntryValues, FilmDoc, Segment } from "../film-types.ts";
import type { EditOp, EntryRef, JsonValue } from "../filmEdit-types.ts";
import type { LibraryEntry } from "../library.mts";
import type { FilmFile } from "../filmEdit-types.ts";
import type { Request } from "../requests.mts";
import { retimeOps } from "../retime.ts";
import { ApiV1Error } from "./apiV1.ts";
import { stopsFromFilm } from "./dropView.ts";

export type Field = {
  path: (string | number)[];
  label: string;
  kind: "number" | "pick" | "text" | "color";
  value: JsonValue;
  options?: string[];
  live: boolean;
  /** The range a number is held to. Left out where there is none. */
  min?: number;
  max?: number;
  /** The entry the path is in when it is not the block's own (the film theme lives in src/scene.json). */
  ref?: EntryRef;
  /**
   * A time on the film's clock rather than a stored number: the edit keeps the block's tie to a stop (only the offset
   * changes). `start`: the start of `seg`; `leanEnd`: the end of a lean, which is its `hold`.
   */
  retime?: { seg: Segment; edge: "start" | "leanEnd" };
};

/** The turn targets a look may take without the scan being measured again (a new one is the agent's job). */
export const PATH_TARGETS = ["path", "pathLow"];

export const KNOWN_THEMES: string[] = Object.keys(THEME_WORDS);

// The classic numbers each effect kind takes. Points, directions and colours need the scan, so they are never listed.
const EFFECT_NUMBERS: Record<string, string[]> = {
  dissolve: ["speed", "reach", "above", "edge"],
  scan: ["speed", "depth", "reach"],
  night: ["fall", "rise"],
  builtSnow: ["grow", "meltS"],
  snow: ["grow", "meltS", "fog", "flakes"],
  unroll: ["speed", "lead", "zone", "twist", "reach"],
  ripple: ["speed", "amp", "wave", "life"],
  pattern: ["ramp"],
  morph: ["dur", "radius", "softness"],
  fog: ["amount", "reach", "low", "top", "drift", "halo", "grow", "clearS"],
  grade: ["grow", "clearS", "amount", "saturation"],
};
const LIVE_KEYS: Record<string, string[]> = { morph: ["radius", "softness"], fog: EFFECT_NUMBERS.fog }; // read every frame
const MORPH_LAB_SETTINGS = "settings";

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const num = (v: unknown): number | undefined => (isNum(v) ? v : undefined);
const record = (v: unknown): EntryValues | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as EntryValues) : undefined;

const ms = (x: number): number => Math.round(x * 1000) / 1000;

/** `v` held to the range of its field. */
export const inRange = ({ min = -Infinity, max = Infinity }: { min?: number; max?: number }, v: number): number =>
  Math.min(max, Math.max(min, v));

/** Does this leave a fog block with neither fog nor mist? The film's own rule refuses that, and it stops the film loading. */
const leavesNoFog = (values: Map<string, JsonValue>, label: string, value: JsonValue): boolean =>
  value === 0 && ((label === "amount" && values.get("low") === 0) || (label === "low" && values.get("amount") === 0));

const rangeOf = (kind: string, key: string): { min?: number; max?: number } => {
  if (kind !== "fog") return {};
  const { min, max } = WEATHER_FIELDS[key as WeatherField];
  return { min, ...(Number.isFinite(max) && { max }) };
};

const prefixed = (prefix: (string | number)[], key: string): (string | number)[] => [...prefix, key];

const effectFields = (kind: string, values: EntryValues, prefix: (string | number)[], library: LibraryEntry[], item?: FxItem): Field[] => {
  const fields: Field[] = [];
  const live = new Set(LIVE_KEYS[kind] ?? []);
  for (const key of EFFECT_NUMBERS[kind] ?? []) {
    // `item` (fog only) holds the numbers the film leaves to their defaults.
    const v = num(values[key]) ?? num((item as Record<string, unknown> | undefined)?.[key]);
    if (v === undefined) continue;
    fields.push({ path: prefixed(prefix, key), label: key, kind: "number", value: v, live: live.has(key), ...rangeOf(kind, key) });
  }
  // Film entry values omit arrays. The resolved item still has the authored RGB.
  const color = item?.kind === "fog" ? item.color : values.color;
  if (kind === "fog" && validWeatherValue(WEATHER_FIELDS.color, color)) {
    fields.push({ path: prefixed(prefix, "color"), label: "color", kind: "color", value: color as number[], live: true });
  }
  if (kind === "pattern") {
    const defaults = library.find((e) => e.group === "Effects" && e.id === "pattern")?.patternDefaults as
      | Record<string, unknown>
      | undefined;
    const given = record(values[MORPH_LAB_SETTINGS]) ?? {};
    const keys = new Set<string>([...Object.keys(defaults ?? {}).filter((k) => isNum(defaults?.[k])), ...Object.keys(given).filter((k) => isNum(given[k]))]);
    for (const key of keys) {
      const v = num(given[key]) ?? num(defaults?.[key]);
      if (v === undefined) continue;
      fields.push({ path: [...prefix, MORPH_LAB_SETTINGS, key], label: key, kind: "number", value: v, live: true });
    }
  }
  return fields;
};

const graphicFields = (kind: string | undefined, values: EntryValues, prefix: (string | number)[], library: LibraryEntry[]): Field[] => {
  const fields: Field[] = [];
  const designs = library.find((e) => e.group === "Graphics" && e.id === kind)?.designs ?? [];
  if (designs.length > 0) {
    const current = typeof values.design === "string" ? values.design : designs[0].id;
    const options = designs.map((d) => d.id);
    if (!options.includes(current)) options.push(current);
    fields.push({ path: prefixed(prefix, "design"), label: "design", kind: "pick", value: current, options, live: false });
    fields.push({ path: prefixed(prefix, "seed"), label: "seed", kind: "number", value: num(values.seed) ?? 0, live: false });
  } else if (isNum(values.seed)) {
    fields.push({ path: prefixed(prefix, "seed"), label: "seed", kind: "number", value: values.seed, live: false });
  }
  return fields;
};

const themeField = (film: FilmDoc): Field[] => {
  const current = film.values?.theme ?? "";
  const options = [...KNOWN_THEMES];
  if (current && !options.includes(current)) options.push(current);
  return [{ path: [], label: "Film theme", kind: "text", value: current, options, live: false, ref: { list: "SCENE", key: "theme" } }];
};

/**
 * The settings the inspector offers for block `seg`. Nothing that needs measuring the scan is listed (a graphic's
 * position or size, the surface it hangs from, a point). On a draft block the paths are into the draft's `cue`.
 */
export const fieldsFor = (seg: Segment, film: FilmDoc, library: LibraryEntry[], requests: Request[] = []): Field[] => {
  if (seg.draftId !== undefined) {
    const req = requests.find((r) => r.kind === "draft" && r.id === `d${seg.draftId}`);
    const cue = req?.cue as EntryValues | null | undefined;
    if (!req || !cue) return [];
    if (req.item?.group === "Graphics") return graphicFields(req.item.id, cue, [], library);
    return effectFields(typeof cue.kind === "string" ? cue.kind : req.item?.id ?? "", cue, [], library);
  }
  const ref = seg.ref;
  const values = film.values;
  if (!ref || !values) return [];
  switch (ref.list) {
    case "EFFECTS": {
      const v = values.effects[ref.index];
      const item = v?.kind === "fog" ? film.track?.fx?.items[ref.index] : undefined;
      return v ? effectFields(String(v.kind ?? seg.label), v, [], library, item?.kind === "fog" ? item : undefined) : [];
    }
    case "GFX": {
      const g = values.graphics[ref.index];
      if (!g) return [];
      if (seg.fxIndex !== undefined) {
        const c = values.graphicFx[ref.index]?.[seg.fxIndex];
        return c ? effectFields(String(c.kind ?? seg.label), c, ["fx", seg.fxIndex], library) : [];
      }
      return [...graphicFields(typeof g.kind === "string" ? g.kind : undefined, g, [], library), ...themeField(film)];
    }
    case "LOOKS": {
      const v = values.looks[ref.index];
      if (!v) return [];
      const fields: Field[] = [{ path: ["start"], label: "start", kind: "number", value: ms(seg.t0), live: false, retime: { seg, edge: "start" } }];
      if (isNum(v.dur)) fields.push({ path: ["dur"], label: "dur", kind: "number", value: v.dur, live: false });
      if (typeof v.target === "string") {
        const options = [...new Set([...film.subjects.map((s) => s.name), ...PATH_TARGETS])];
        if (!options.includes(v.target)) options.push(v.target);
        fields.push({ path: ["target"], label: "target", kind: "pick", value: v.target, options, live: false });
      }
      return fields;
    }
    case "LEANS": {
      if (!values.leans?.[ref.index]) return [];
      return [
        { path: ["start"], label: "start", kind: "number", value: ms(seg.t0), live: false, retime: { seg, edge: "start" } },
        { path: ["end"], label: "end", kind: "number", value: ms(seg.t1), live: false, retime: { seg, edge: "leanEnd" } },
      ];
    }
    case "PORTAL_KEYS": {
      const v = values.portals[ref.index];
      if (!v) return [];
      const fields: Field[] = [];
      // ignite and close are the starts of the ring-opens and shuts blocks of this portal
      const blockOf = (label: string): Segment | undefined => {
        for (const row of film.timeline.rows) {
          if (row.id !== "portals" || row.kind !== "segments") continue;
          const hit = row.segments.find((s) => s.label === label && s.ref?.list === "PORTAL_KEYS" && s.ref.index === ref.index);
          if (hit) return hit;
        }
        return undefined;
      };
      for (const [key, label] of [["ignite", "ring opens"], ["close", "shuts"]] as const) {
        const block = blockOf(label);
        if (block) fields.push({ path: [key], label: key, kind: "number", value: ms(block.t0), live: false, retime: { seg: block, edge: "start" } });
      }
      for (const key of ["openS", "closeS"]) {
        const n = num(v[key]);
        if (n !== undefined) fields.push({ path: [key], label: key, kind: "number", value: n, live: false });
      }
      return fields;
    }
    default:
      return [];
  }
};

/** The edit that gives `field` of block `seg` the value `value`. */
export const fieldOps = (seg: Segment, field: Field, value: JsonValue, film: FilmDoc): EditOp[] => {
  const ref = field.ref ?? seg.ref;
  if (!ref) return [];
  if (field.retime) {
    if (typeof value !== "number" || !Number.isFinite(value)) return [];
    const { seg: block, edge } = field.retime;
    if (edge === "start") return retimeOps(block, stopsFromFilm(film), "start", value);
    // a lean ends when it has come in, held and gone out: its end moves by changing the hold
    const lean = ref.list === "LEANS" ? film.values?.leans?.[ref.index] : undefined;
    const inDur = num(lean?.inDur);
    const outDur = num(lean?.outDur);
    if (inDur === undefined || outDur === undefined) return [];
    const hold = ms(value - block.t0 - inDur - outDur);
    return hold >= 0 ? [{ op: "set", ref, path: ["hold"], value: hold }] : [];
  }
  // a Morph Lab setting on a pattern that has no `settings` object yet: write the object itself
  if (ref.list === "EFFECTS" && field.path.length === 2 && field.path[0] === MORPH_LAB_SETTINGS) {
    if (!record(film.values?.effects[ref.index]?.[MORPH_LAB_SETTINGS])) {
      return [{ op: "set", ref, path: [MORPH_LAB_SETTINGS], value: { [String(field.path[1])]: value } }];
    }
  }
  return [{ op: "set", ref, path: field.path, value }];
};

/** A draft's cue with `field` set to `value` (a draft edits its own cue, not the film files). */
export const cueWith = (cue: Record<string, JsonValue>, field: Field, value: JsonValue): Record<string, JsonValue> => {
  const out: Record<string, JsonValue> = { ...cue };
  let node = out;
  field.path.forEach((key, i) => {
    const k = String(key);
    if (i === field.path.length - 1) node[k] = value;
    else {
      const next = node[k];
      const copy: Record<string, JsonValue> = next && typeof next === "object" && !Array.isArray(next) ? { ...next } : {};
      node[k] = copy;
      node = copy;
    }
  });
  return out;
};

const secs = (t: number): string => `${Math.round(t * 100) / 100} s`;

/** The user's words for a change the window refused, to hand to the agent as a request. */
export const describeChange = (
  seg: Segment,
  change: { field: Field; value: JsonValue } | { retime: string; t: number } | { remove: true },
): string => {
  const what = `"${seg.label}" at ${secs(seg.t0)}`;
  if ("remove" in change) return `Delete ${what}.`;
  if ("retime" in change) return `${change.retime} ${what} to ${secs(change.t)}.`;
  return `Change ${change.field.label} of ${what} to ${String(change.value)}.`;
};

/** What the window asks before dragging a `wake` graphic. */
export const WAKE_QUESTION = "Fix it to this time instead of waking?";

/** The ops a drag of a `wake` graphic sends once the user says yes: stop waking, then set the time. */
export const fixWakeOps = (seg: Segment, newT: number, edge: "move" | "start" | "end" = "start"): EditOp[] => {
  if (!seg.ref) return [];
  const ms = (x: number): number => Math.round(x * 1000) / 1000;
  const ops: EditOp[] = [
    { op: "unset", ref: seg.ref, path: ["wake"] },
    { op: "set", ref: seg.ref, path: ["t0"], value: ms(newT) },
  ];
  // a moved block keeps its length: `until` moves with t0
  if (edge === "move" && seg.endAt !== undefined) ops.push({ op: "set", ref: seg.ref, path: ["until"], value: ms(seg.endAt + (newT - seg.t0)) });
  return ops;
};

/** The ops that delete block `seg`, or null when the writer cannot (a graphic's companion effect shares its graphic's ref: a delete would remove the whole graphic). */
export const deleteOps = (seg: Segment): EditOp[] | null =>
  seg.ref && seg.fxIndex === undefined ? [{ op: "delete", ref: seg.ref }] : null;

export type Versions = Record<FilmFile, string>;
export type EditOutcome =
  | { kind: "done"; versions: Versions; step: number | null; notes: string[]; check?: string | null }
  | { kind: "conflict"; message: string } // a film file changed since the film the page shows was built: reload and try again
  | { kind: "refused"; message: string } // the writer would not make it safely; nothing was written
  | { kind: "failed"; message: string };

/**
 * The versions an edit computed from the film on screen is based on: the film's own (`sourceVersions`), so a film
 * older than the disk is a 409 and a reload, never an overwrite; the versions the page holds fill any file the film
 * does not name (an older server's film names none). Null when neither side knows all three.
 */
export const editBase = (film: FilmDoc | null, held: Versions | null): Versions | null => {
  const merged = { ...(held ?? {}), ...(film?.sourceVersions ?? {}) } as Partial<Versions>;
  const files: FilmFile[] = ["src/blocking.ts", "src/gfxItems.ts", "src/scene.json"];
  return files.every((f) => typeof merged[f] === "string") ? (merged as Versions) : null;
};

/**
 * What the page's own successful edits have written since the film on screen was built: `from` is the base of the
 * first, `writes` the versions each left (the last is the latest).
 */
export type OwnChain = { from: Versions; writes: Versions[] } | null;

const sameVersions = (a: Partial<Versions> | undefined, b: Versions): boolean =>
  !!a && (Object.keys(b) as FilmFile[]).every((f) => a[f] === b[f]);

const inChain = (chain: NonNullable<OwnChain>, v: Partial<Versions> | undefined): boolean =>
  sameVersions(v, chain.from) || chain.writes.some((w) => sameVersions(v, w));

/**
 * The base for the next edit. Plain field edits (`chainable`) made before the film catches up chain on the page's own
 * latest versions while the film on screen is `from` or one of the page's own writes (a film built from a middle write
 * may arrive late); the page's own edit is no outside change, and the server still refuses with a 409 if anything else
 * touched the files. Deletes, drags and retimes keep the strict base.
 */
export const planBase = (
  film: FilmDoc | null,
  held: Versions | null,
  chain: OwnChain,
  chainable: boolean,
): { base: Versions | null; chained: boolean } => {
  if (chainable && chain && inChain(chain, film?.sourceVersions)) return { base: chain.writes[chain.writes.length - 1], chained: true };
  return { base: editBase(film, held), chained: false };
};

/** The chain after an edit that landed with `result` versions. Only a plain field edit extends (or starts) it. */
export const nextChain = (chain: OwnChain, planned: { base: Versions | null; chained: boolean }, result: Versions, chainable: boolean): OwnChain => {
  if (!chainable || !planned.base) return null;
  if (planned.chained && chain) return { from: chain.from, writes: [...chain.writes, result].slice(-20) };
  return { from: planned.base, writes: [result] };
};

/**
 * The chain once `film` is on screen (or its versions are patched in): kept only while the film is part of it. A film
 * that is not (an outside change, or the bytes an undo restored) ends it, so it can never be chained onto again.
 */
export const chainAfterFilm = (chain: OwnChain, film: FilmDoc): OwnChain => (chain && inChain(chain, film.sourceVersions) ? chain : null);

/** Are the two films the same apart from the versions they were built from and a portal check's mark? */
export const sameFilm = (a: FilmDoc, b: FilmDoc): boolean => {
  const plain = (_k: string, v: unknown): unknown => (_k === "sourceVersions" || _k === "check" ? undefined : v);
  return JSON.stringify(a, plain) === JSON.stringify(b, plain);
};

/**
 * Sends `ops` as ONE edit (one history step, written whole or not at all) against `base`. A 409 says the film
 * changed under the page; a 422 says the writer would not make it, and nothing was written.
 */
export const runEdits = async (
  ops: EditOp[],
  base: Versions,
  apply: (ops: EditOp[], base: Versions) => Promise<{ versions: Versions; step: { id: number } | null; note?: string; check?: string | null }>,
): Promise<EditOutcome> => {
  try {
    const res = await apply(ops, base);
    return {
      kind: "done",
      versions: res.versions,
      step: res.step ? res.step.id : null,
      notes: res.note ? [res.note] : [],
      ...(res.check !== undefined ? { check: res.check } : {}),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (err instanceof ApiV1Error && err.status === 409) return { kind: "conflict", message };
    if (err instanceof ApiV1Error && err.status === 422) return { kind: "refused", message };
    return { kind: "failed", message };
  }
};

export type InspectorOptions = {
  /** Saves a new value. False when it was not saved. */
  onChange: (seg: Segment, field: Field, value: JsonValue) => Promise<boolean | void> | void;
  /** While a live field is being dragged (before release). */
  onLive?: (seg: Segment, field: Field, value: JsonValue) => void;
  onDelete: (seg: Segment) => Promise<void> | void;
  onSendToAgent: (text: string, seg: Segment) => Promise<void> | void;
};

export type Inspector = {
  /** Show the block's settings (null clears the panel). */
  show: (seg: Segment | null, film: FilmDoc, library: LibraryEntry[], requests: Request[]) => void;
  /** One line under the fields; `agentText` adds a button that hands the change to the agent. */
  setStatus: (message: string | null, kind?: "ok" | "error" | "note", agentText?: string) => void;
  selected: () => Segment | null;
  destroy: () => void;
};

export const createInspector = (host: HTMLElement, o: InspectorOptions): Inspector => {
  host.classList.add("inspector");
  host.hidden = true;
  const title = document.createElement("div");
  title.className = "inspector-title";
  const body = document.createElement("div");
  body.className = "inspector-fields";
  const status = document.createElement("div");
  status.className = "inspector-status";
  status.hidden = true;
  const actions = document.createElement("div");
  actions.className = "inspector-actions";
  const del = document.createElement("button");
  del.type = "button";
  del.className = "btn btn-small btn-danger";
  del.textContent = "Delete";
  actions.append(del);
  host.append(title, body, status, actions);

  let seg: Segment | null = null;
  let listId = 0;
  // What each field of the block holds now, with the edits the film on the page does not show yet.
  let values = new Map<string, JsonValue>();

  const setStatus: Inspector["setStatus"] = (message, kind = "note", agentText) => {
    status.textContent = "";
    status.hidden = !message;
    status.dataset.kind = kind;
    if (!message) return;
    status.append(document.createTextNode(message));
    if (agentText && seg) {
      const current = seg;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-small";
      btn.textContent = "Send it to the agent";
      btn.addEventListener("click", () => {
        btn.disabled = true;
        // A draft waits for the user's Submit; nothing is sent to the agent yet.
        void Promise.resolve()
          .then(() => o.onSendToAgent(agentText, current))
          .then(() => setStatus("Saved as a draft: press Submit to send it.", "ok"))
          .catch((err: unknown) => setStatus(`Could not save the draft: ${err instanceof Error ? err.message : String(err)}`, "error"));
      });
      status.append(" ", btn);
    }
  };

  const input = (current: Segment, f: Field): HTMLElement => {
    const wrap = document.createElement("label");
    wrap.className = "inspector-field";
    const name = document.createElement("span");
    name.textContent = f.label;
    wrap.append(name);
    let el: HTMLInputElement | HTMLSelectElement;
    if (f.kind === "pick") {
      const sel = document.createElement("select");
      for (const opt of f.options ?? []) {
        const op = document.createElement("option");
        op.value = opt;
        op.textContent = opt;
        sel.append(op);
      }
      sel.value = String(f.value);
      el = sel;
    } else {
      const inp = document.createElement("input");
      inp.type = f.kind;
      if (f.kind === "number") {
        inp.step = "any";
        if (f.min !== undefined) inp.min = String(f.min);
        if (f.max !== undefined) inp.max = String(f.max);
      }
      inp.value = f.kind === "color" ? cssOf((f.value as number[]).map(c =>
        c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055) as [number, number, number]) : String(f.value);
      if (f.kind === "text" && f.options) {
        const list = document.createElement("datalist");
        list.id = `inspector-list-${++listId}`;
        for (const opt of f.options) {
          const op = document.createElement("option");
          op.value = opt;
          list.append(op);
        }
        inp.setAttribute("list", list.id);
        wrap.append(list);
      }
      el = inp;
    }
    const read = (): JsonValue | undefined => {
      if (f.kind === "color") return vecOf(el.value).map(c =>
        c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      if (f.kind !== "number") return el.value;
      const n = Number.parseFloat(el.value);
      return Number.isFinite(n) ? inRange(f, n) : undefined;
    };
    if (f.live) {
      el.addEventListener("input", () => {
        const v = read();
        if (v !== undefined) o.onLive?.(current, f, v);
      });
    }
    el.addEventListener("change", () => {
      const v = read();
      if (v === undefined) {
        el.value = String(f.value);
        return;
      }
      if (f.kind === "number") el.value = String(v); // shows the end of the range when more was typed
      if (v === f.value) {
        if (f.live) o.onLive?.(current, f, v); // dragged back to the file's value
        return;
      }
      const held = values, before = held.get(f.label) ?? f.value;
      if (leavesNoFog(held, f.label, v)) {
        el.value = String(before);
        if (f.live) o.onLive?.(current, f, before);
        setStatus("Keep some fog or some mist, or delete the block.", "error");
        return;
      }
      setStatus(null);
      held.set(f.label, v);
      void Promise.resolve(o.onChange(current, f, v)).then(saved => {
        if (saved === false && held.get(f.label) === v) held.set(f.label, before);
      });
    });
    wrap.append(el);
    return wrap;
  };

  del.addEventListener("click", () => {
    if (seg) void Promise.resolve(o.onDelete(seg));
  });

  return {
    show: (next, film, library, requests) => {
      seg = next;
      body.textContent = "";
      setStatus(null);
      if (!next) {
        host.hidden = true;
        return;
      }
      host.hidden = false;
      title.textContent = `${next.label} · ${secs(next.t0)}${next.t1 > next.t0 ? ` to ${secs(next.t1)}` : ""}`;
      const fields = fieldsFor(next, film, library, requests);
      values = new Map(fields.map(f => [f.label, f.value]));
      for (const f of fields) body.append(input(next, f));
      if (fields.length === 0) {
        const none = document.createElement("div");
        none.className = "inspector-none";
        none.textContent = next.ref || next.draftId !== undefined ? "Drag the block or its edges to retime it." : "Nothing to edit here.";
        body.append(none);
      }
      del.hidden = !(next.ref || next.draftId !== undefined);
    },
    setStatus,
    selected: () => seg,
    destroy: () => {
      host.textContent = "";
      host.hidden = true;
    },
  };
};
