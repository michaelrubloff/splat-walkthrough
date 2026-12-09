// The MCP tools. Each one is a thin call of a window route; none writes a film file.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { FilmDoc, Segment } from "../src/film-types.ts";
import type { EditOp, EntryRef, JsonValue } from "../src/filmEdit-types.ts";
import { listRequests } from "../src/requests.mts";
import { retimeOps } from "../src/retime.ts";
import { WindowClosedError, WindowError, callWindow, type Checkin } from "./windowClient.mts";

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
type Result = { content: Content[]; isError?: boolean };
type Versions = Record<string, string | number>;

export const FROM_FILES = "window closed, from files";

const text = (s: string): Result => ({ content: [{ type: "text", text: s }] });
const fail = (s: string): Result => ({ content: [{ type: "text", text: s }], isError: true });
const json = (v: unknown): string => JSON.stringify(v, null, 1);
const jpeg = (data: string): Content => ({ type: "image", data, mimeType: "image/jpeg" });

const guard = (fn: () => Promise<Result>) => async (): Promise<Result> => {
  try {
    return await fn();
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
};

// ---- film reading ---------------------------------------------------------------------------------------------

const visible = (s: Segment): boolean => s.draftId === undefined; // drafts are not part of the film (spec 6.2)

const summarize = (film: FilmDoc) => {
  const stops = stopsOf(film);
  return {
    project: film.project,
    durationS: film.timeline.durationS,
    fps: film.timeline.fps,
    move: film.move,
    stops: stops.map((s, i) => ({ stop: i, arr: s.arr, dep: s.dep })),
    rows: film.timeline.rows.flatMap((row): Record<string, unknown>[] => {
      if (row.kind === "graph") return [];
      if (row.kind === "marks") return [{ id: row.id, label: row.label, marks: row.marks }];
      return [{
        id: row.id,
        label: row.label,
        segments: row.segments.filter(visible).map((s) => ({
          t0: s.t0, t1: s.t1, label: s.label,
          ...(s.detail ? { detail: s.detail } : {}), ...(s.ref ? { ref: s.ref } : {}),
        })),
      }];
    }),
  };
};

const stopsOf = (film: FilmDoc): { arr: number; dep: number }[] => {
  const walk = film.timeline.rows.find((r) => r.id === "walk" && r.kind === "segments");
  const out: { arr: number; dep: number }[] = [];
  if (!walk || walk.kind !== "segments") return out;
  for (const seg of walk.segments) {
    const m = /^stop\s+(\d+)$/i.exec(seg.label.trim());
    if (m) out[Number(m[1])] = { arr: seg.t0, dep: seg.t1 };
  }
  return out;
};

const activeAt = (film: FilmDoc, t: number) => ({
  t,
  active: film.timeline.rows.flatMap((row) => {
    if (row.kind !== "segments") return [];
    const hits = row.segments.filter((s) => visible(s) && s.t0 <= t && t < s.t1);
    return hits.length ? [{ row: row.id, segments: hits.map((s) => ({ t0: s.t0, t1: s.t1, label: s.label, ...(s.detail ? { detail: s.detail } : {}), ...(s.ref ? { ref: s.ref } : {}) })) }] : [];
  }),
  marks: film.timeline.rows.flatMap((row) => (row.kind === "marks" ? row.marks.filter((m) => Math.abs(m.t - t) <= 0.5).map((m) => ({ row: row.id, ...m })) : [])),
});

const filmFromFile = (projectDir: string): FilmDoc => {
  try {
    return JSON.parse(readFileSync(join(projectDir, "review", "out", "film.json"), "utf8")) as FilmDoc;
  } catch {
    throw new Error("no film.json to read: start the window once with node review/review.mts <project> so it writes review/out/film.json");
  }
};

/** The film from the window, or from review/out/film.json when the window is closed (`closed` is then true). */
const loadFilm = async (projectDir: string): Promise<{ film: FilmDoc; closed: boolean }> => {
  try {
    return { film: await callWindow<FilmDoc>(projectDir, "GET", "/api/film"), closed: false };
  } catch (err) {
    if (!(err instanceof WindowClosedError)) throw err;
    return { film: filmFromFile(projectDir), closed: true };
  }
};

// ---- input shapes ---------------------------------------------------------------------------------------------

const entryRef = z.union([
  z.object({ list: z.enum(["EFFECTS", "LOOKS", "LEANS", "PORTAL_KEYS"]), index: z.number().int().min(0) }),
  z.object({ list: z.literal("GFX"), index: z.number().int().min(0), name: z.string() }),
  z.object({ list: z.literal("SCENE"), key: z.literal("theme") }),
]).describe('The film entry: {list: "EFFECTS", index: 0}, a graphic {list: "GFX", index: 0, name}, or {list: "SCENE", key: "theme"}; the refs are in film_summary.');
const pathSchema = z.array(z.union([z.string(), z.number().int()])).describe('Where in the entry, e.g. ["speed"] or ["fx", 0, "back"].');
const highlightSchema = z.union([
  z.object({ list: z.enum(["EFFECTS", "LOOKS", "LEANS", "PORTAL_KEYS"]), index: z.number().int().min(0) }),
  z.object({ list: z.literal("GFX"), index: z.number().int().min(0), name: z.string() }),
  z.object({ draftId: z.number().int().min(1) }),
]).optional().describe("A block to highlight.");
const requestId = z.string().regex(/^[dn][1-9]\d*$/, 'a request id like "d12" or "n7"');

const editRefOk = (ref: unknown): ref is EntryRef => typeof ref === "object" && ref !== null && "list" in ref;
const sameRef = (a: EntryRef, b: EntryRef): boolean =>
  a.list === b.list && ("index" in a && "index" in b ? a.index === b.index : true) && ("name" in a && "name" in b ? a.name === b.name : true)
  && ("key" in a && "key" in b ? a.key === b.key : true);

// ---- registration ---------------------------------------------------------------------------------------------

const READ = { readOnlyHint: true } as const;
const SAFE_WRITE = { destructiveHint: false } as const;
const IDEMPOTENT = { idempotentHint: true, destructiveHint: false } as const;
const DESTRUCTIVE = { destructiveHint: true } as const;

export function registerTools(server: McpServer, projectDir: string, agent: Checkin): void {
  const win = <T,>(method: string, path: string, body?: unknown) => callWindow<T>(projectDir, method, path, body);
  const callerOrFail = async (): Promise<string> => {
    const caller = await agent.caller();
    if (!caller) throw new WindowClosedError();
    return caller;
  };

  /** One edit with fresh versions; on a 409 re-reads the versions and reports instead of trying again. */
  const edit = async (op: EditOp, what: string): Promise<Result> => {
    const base = await win<Versions>("GET", "/api/v1/versions");
    try {
      const got = await win<{ versions: Versions; step: { id: number } | null; note?: string }>("POST", "/api/v1/edit", { op, base });
      return text(`${what}. ${got.step ? `Undo step ${got.step.id} (undo reverts it). ` : ""}${got.note ?? ""}Check it with show_moment.`.trim());
    } catch (err) {
      if (err instanceof WindowError && err.status === 409) {
        await win<Versions>("GET", "/api/v1/versions");
        return fail(`${err.message} A film file changed since you read it (the user or another edit): read the file again, then repeat the edit if it still applies.`);
      }
      throw err;
    }
  };

  server.registerTool("film_summary", {
    description: "The film at a glance: duration, stops, and every timeline row with its entries (times, labels, refs). Draft blocks are left out. Works from files when the window is closed.",
    annotations: READ,
  }, guard(async () => {
    const { film, closed } = await loadFilm(projectDir);
    return text(`${closed ? FROM_FILES + "\n" : ""}${json(summarize(film))}`);
  }));

  server.registerTool("list_requests", {
    description: "Every open request (drafts and notes) with its stage (draft, submitted, taken). Works from files when the window is closed.",
    inputSchema: { stage: z.enum(["draft", "submitted", "taken"]).optional().describe("Only this stage.") },
    annotations: READ,
  }, async ({ stage }) => guard(async () => {
    try {
      const got = await win<{ requests: unknown[] }>("GET", `/api/v1/requests${stage ? `?stage=${stage}` : ""}`);
      return text(json(got.requests));
    } catch (err) {
      if (!(err instanceof WindowClosedError)) throw err;
      return text(`${FROM_FILES}\n${json(listRequests(projectDir, { status: "open", ...(stage ? { stage } : {}) }))}`);
    }
  })());

  server.registerTool("library_search", {
    description: "Find Library items (effects, graphics, portals, movement, backgrounds) by words. Returns each match's exact example line and its settings.",
    inputSchema: { words: z.string().min(1).describe('For example "dissolve" or "ticker sign".') },
    annotations: READ,
  }, async ({ words }) => guard(async () => {
    const lib = await win<{ entries: LibraryItem[] }>("GET", "/api/library");
    const wanted = words.toLowerCase().split(/\s+/).filter(Boolean);
    const scored = lib.entries.map((e) => {
      const hay = `${e.group} ${e.id} ${e.name} ${e.description} ${(e.modeGroups ?? []).flatMap((g) => [g.family, ...g.modes.map((m) => m.id + " " + m.label)]).join(" ")}`.toLowerCase();
      const name = `${e.id} ${e.name}`.toLowerCase();
      const hits = wanted.filter((w) => hay.includes(w));
      return { e, score: hits.length === wanted.length ? hits.length * 2 + wanted.filter((w) => name.includes(w)).length : 0 };
    }).filter((s) => s.score > 0).sort((a, b) => b.score - a.score).slice(0, 5);
    if (!scored.length) return text(`No Library item matches "${words}". Try one word.`);
    return text(json(scored.map(({ e }) => ({ group: e.group, id: e.id, name: e.name, description: e.description, example: e.example, settings: e.settings }))));
  })());

  server.registerTool("active_at", {
    description: "What the film has active at a time (seconds): walk, effects, graphics, and marks within half a second. Works from files when the window is closed.",
    inputSchema: { t: z.number().min(0).describe("Seconds.") },
    annotations: READ,
  }, async ({ t }) => guard(async () => {
    const { film, closed } = await loadFilm(projectDir);
    return text(`${closed ? FROM_FILES + "\n" : ""}${json(activeAt(film, t))}`);
  })());

  server.registerTool("take_request", {
    description: "Take the oldest submitted request (the user's note or Library drop): its text, time, clicked point, the Library item and example line, what the film has active then, and a still of the preview. The same take again returns the same request until you close it. If nothing is submitted it says how many drafts are unsent: ask the user before submitting them.",
    annotations: SAFE_WRITE,
  }, guard(async () => {
    const caller = await callerOrFail();
    const got = await win<TakeAnswer>("POST", "/api/v1/requests/take", { caller });
    if ("none" in got) {
      return text(got.unsent > 0
        ? `Nothing submitted. The user has ${got.unsent} draft${got.unsent === 1 ? "" : "s"} not sent yet: tell them, and call submit_drafts only after they say yes.`
        : "Nothing submitted.");
    }
    const { still, ...rest } = got;
    const content: Content[] = [{ type: "text", text: json(rest) }];
    if (still && "jpeg" in still) content.push(jpeg(still.jpeg), { type: "text", text: `Still of the preview at ${still.t} s.` });
    else if (still) content.push({ type: "text", text: `No still: ${still.error}` });
    return { content };
  }));

  server.registerTool("give_back_request", {
    description: "Give a request you took back to submitted, untouched, when you cannot do it. Safe to repeat.",
    inputSchema: { id: requestId },
    annotations: IDEMPOTENT,
  }, async ({ id }) => guard(async () => text(json(await win("POST", `/api/v1/requests/${id}/give-back`, {}))))());

  server.registerTool("close_request", {
    description: "Close a request you took, with a one-line reply for the user. Your film-file writes since the take become one undo step the user can reverse. Closing twice with the same reply is fine.",
    inputSchema: { id: requestId, reply: z.string().min(1).describe("One line saying what you did.") },
    annotations: IDEMPOTENT,
  }, async ({ id, reply }) => guard(async () => {
    const caller = await callerOrFail();
    return text(json(await win("POST", `/api/v1/requests/${id}/close`, { caller, reply })));
  })());

  server.registerTool("submit_drafts", {
    description: "Send the user's unsent drafts to the agent queue. Only after the user has said yes: drafts are theirs to send.",
    inputSchema: { ids: z.array(requestId).optional().describe("Only these; every draft when left out.") },
    annotations: SAFE_WRITE,
  }, async ({ ids }) => guard(async () => text(json(await win("POST", "/api/v1/requests/submit", ids ? { ids } : {}))))());

  server.registerTool("show_moment", {
    description: "Move the window's playhead to a time and highlight a block, so the user sees the result.",
    inputSchema: { t: z.number().min(0), highlight: highlightSchema },
    annotations: READ,
  }, async ({ t, highlight }) => guard(async () => {
    await win("POST", "/api/v1/seek", { t, ...(highlight ? { highlight } : {}) });
    return text(`Playhead at ${t} s.`);
  })());

  server.registerTool("grab_still", {
    description: "A picture of the live preview at a time (the playhead when left out). Needs the window open in a browser tab.",
    inputSchema: { t: z.number().min(0).optional() },
    annotations: READ,
  }, async ({ t }) => guard(async () => {
    const got = await win<{ jpeg: string; t: number }>("POST", "/api/v1/still", t === undefined ? {} : { t });
    return { content: [jpeg(got.jpeg), { type: "text" as const, text: `Still at ${got.t} s.` }] };
  })());

  server.registerTool("set_value", {
    description: "Set one value in a film entry (for example an effect's speed). Undo reverts it. Read the film file first if you are unsure of the path.",
    inputSchema: { ref: entryRef, path: pathSchema, value: z.json() },
    annotations: SAFE_WRITE,
  }, async ({ ref, path, value }) => guard(() =>
    edit({ op: "set", ref: ref as EntryRef, path, value: value as JsonValue }, `Set ${ref.list} ${path.join(".")}`))());

  server.registerTool("retime", {
    description: "Move a timeline block's start or end, or the whole block, to a time in seconds. Ties to a stop are kept. Undo reverts it.",
    inputSchema: {
      ref: entryRef,
      edge: z.enum(["move", "start", "end"]).describe("move: the whole block; start; end."),
      t: z.number().min(0).describe("The new time in seconds."),
    },
    annotations: SAFE_WRITE,
  }, async ({ ref, edge, t }) => guard(async () => {
    const film = await win<FilmDoc>("GET", "/api/film");
    const segs = film.timeline.rows.flatMap((r) => (r.kind === "segments" ? r.segments : []))
      .filter((s) => s.draftId === undefined && s.ref && editRefOk(ref) && sameRef(s.ref, ref as EntryRef));
    const seg = segs.find((s) => s.fxIndex === undefined) ?? segs[0];
    if (!seg) return fail("No block on the timeline has that ref: read film_summary for the refs.");
    const ops = retimeOps(seg, stopsOf(film), edge, t);
    if (!ops.length) return fail(`That block's ${edge} cannot be moved by time (it may be tied by wake, or have no stored end). Use set_value on the field, or ask the user.`);
    let last: Result = text("");
    for (const op of ops) {
      last = await edit(op, `Moved ${seg.label} ${edge} to ${t} s`);
      if (last.isError) return last;
    }
    // each op is its own undo step
    return ops.length > 1 ? text(`${(last.content[0] as { text: string }).text} It took ${ops.length} edits: call undo ${ops.length} times to revert it.`) : last;
  })());

  server.registerTool("undo", {
    description: "Undo the newest change in the film files (yours or the user's). Undoing a closed request's step reopens that request. Refuses rather than overwrite newer text.",
    annotations: SAFE_WRITE,
  }, guard(async () => {
    const { steps } = await win<{ steps: { id: number }[] }>("GET", "/api/v1/history?limit=1");
    if (!steps.length) return text("Nothing to undo.");
    const got = await win<{ step: { id: number } | null; note?: string }>("POST", "/api/v1/undo", { step: steps[0].id });
    return text(got.step ? `Undid step ${got.step.id}. ${got.note ?? ""}`.trim() : got.note ?? "That step was already undone.");
  }));

  server.registerTool("delete_entry", {
    description: "Delete a film entry (an effect, graphic, look...). Ask the user first. Undo restores it.",
    inputSchema: { ref: entryRef },
    annotations: DESTRUCTIVE,
  }, async ({ ref }) => guard(() => edit({ op: "delete", ref: ref as EntryRef }, `Deleted ${ref.list}`))());

  server.registerTool("delete_note", {
    description: "Delete a note (and its thumbnail). Ask the user first. This cannot be undone.",
    inputSchema: { id: z.union([z.number().int().min(1), z.string().regex(/^n?[1-9]\d*$/)]).describe('The note id, 7 or "n7".') },
    annotations: DESTRUCTIVE,
  }, async ({ id }) => guard(async () => {
    const num = String(id).replace(/^n/, "");
    await win("DELETE", `/api/notes/${num}`);
    return text(`Deleted note n${num}.`);
  })());

  server.registerTool("render", {
    description: "Start a render: preview, final or 4k. Ask the user first. If drafts are open the window answers how many would be missing: tell the user, and only if they agree call again with confirmDrafts true.",
    inputSchema: {
      choice: z.enum(["preview", "final", "4k"]),
      confirmDrafts: z.boolean().optional().describe("True only after the user agreed to render without their open drafts."),
    },
    annotations: DESTRUCTIVE,
  }, async ({ choice, confirmDrafts }) => guard(async () => {
    try {
      const got = await win("POST", "/api/render", { choice, ...(confirmDrafts === true ? { confirmDrafts: true } : {}) });
      return text(`Render started. ${json(got)}`);
    } catch (err) {
      if (err instanceof WindowError && err.status === 409 && (err.body as { drafts?: unknown })?.drafts !== undefined) {
        const n = (err.body as { drafts: number }).drafts;
        return fail(`${n} draft${n === 1 ? "" : "s"} won't be in this render. Ask the user; if they agree, call render again with confirmDrafts true.`);
      }
      throw err;
    }
  })());
}

type LibraryItem = {
  group: string; id: string; name: string; description: string; example: string;
  settings: { name: string; type: string; default: string; description: string }[];
  modeGroups?: { family: string; modes: { id: string; label: string }[] }[];
};
type TakeAnswer =
  | { none: true; unsent: number }
  | { request: unknown; context: unknown; still?: { jpeg: string; t: number } | { error: string } };
