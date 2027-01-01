// The MCP tools. Each one is a thin call of a window route; none writes a film file.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Still } from "../src/agentLink.mts";
import type { FilmDoc, Segment } from "../src/film-types.ts";
import type { EditOp, EntryRef, JsonValue } from "../src/filmEdit-types.ts";
import { listRequests, type Request } from "../src/requests.mts";
import { directionFields } from "../src/direction.mts";
import type { HistoryStep } from "../src/history.mts";
import { retimeOps } from "../src/retime.ts";
import { START_COMMAND, WindowClosedError, WindowError, callWindow, type Checkin } from "./windowClient.mts";

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
type Result = { content: Content[]; isError?: boolean };
type Versions = Record<string, string | number>;
type Edit = { op: EditOp } | { ops: EditOp[] };

export const FROM_FILES = "window closed, from files";

const text = (s: string): Result => ({ content: [{ type: "text", text: s }] });
const fail = (s: string): Result => ({ content: [{ type: "text", text: s }], isError: true });
const json = (v: unknown): string => JSON.stringify(v, null, 1);
export const stillCaption = (title: string, shot: Omit<Still, "jpeg">) =>
  `${title} at ${shot.t} s.` + (shot.provisional ? " Provisional view. The survey has not confirmed this pose." : "") +
  (!shot.look ? "" :
    shot.look === "none" ? " Previewing the film without its look." : ` Previewing look ${shot.look}.`);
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

// Draft names, cues, words and locations belong to the local editor until Submit.
const forAgent = (requests: Request[]) => requests.map(r => r.stage === "draft"
  ? { id: r.id, kind: r.kind, stage: r.stage, status: r.status }
  : r);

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
    throw new Error(`no film.json to read: start the window once with ${START_COMMAND} so it writes review/out/film.json`);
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

/**
 * How close_request waits when the window says another session holds the request: an agent only closes a request it
 * believes it took, so this is most likely its own session from before a restart or resume that the window has not
 * yet counted as gone (45 s without a sign of life, when it was killed before it could check out). Tests make it short.
 */
export const CLOSE_RETRY = { everyMs: 5_000, forMs: 50_000 };
export type ToolOptions = {
  /** `now` is the clock of the wait (monotonic, in ms); tests pass their own. */
  closeRetry?: { everyMs: number; forMs: number; now?: () => number };
};

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const READ = { readOnlyHint: true } as const;
const SAFE_WRITE = { destructiveHint: false } as const;
const IDEMPOTENT = { idempotentHint: true, destructiveHint: false } as const;
const DESTRUCTIVE = { destructiveHint: true } as const;

export function registerTools(server: McpServer, projectDir: string, agent: Checkin, o: ToolOptions = {}): void {
  const win = <T,>(method: string, path: string, body?: unknown) => callWindow<T>(projectDir, method, path, body);
  const callerOrFail = async (): Promise<string> => {
    const caller = await agent.caller();
    if (!caller) throw new WindowClosedError();
    return caller;
  };

  /** Steps this server made (id -> the step's time), so `undo` can tell its own from the user's. */
  const own = new Map<number, string>();

  /**
   * The versions of the film files the film the agent reads was built from. Refs are positions in that film, so an
   * edit based on them is refused (409) when a file is newer than the film, never applied to an entry that moved. Fresh
   * versions only when the film does not carry them (an older window, or a film file linked outside the project).
   */
  const filmVersions = async (): Promise<Versions> =>
    (await win<FilmDoc>("GET", "/api/film")).sourceVersions ?? await win<Versions>("GET", "/api/v1/versions");

  /**
   * One edit (or several applied together as one step) against `base`, or against the film's versions when none is
   * given. On a 409 it re-reads nothing and tries nothing again: it reports. The answer names the step as the window
   * labelled it (for example "dissolve speed 4 → 6").
   */
  const edit = async (what: Edit, label: string, base?: Versions): Promise<Result> => {
    const versions = base ?? await filmVersions();
    const caller = await callerOrFail(); // the edit is recorded as the agent's, not the user's
    try {
      const got = await win<{ versions: Versions; step: { id: number; at: string; label: string } | null; note?: string }>(
        "POST", "/api/v1/edit", { ...("ops" in what ? { ops: what.ops } : { op: what.op }), base: versions, caller });
      if (got.step) own.set(got.step.id, got.step.at);
      if (!got.step && !got.note) return text(`Nothing changed: the film already has that (${label}).`);
      const said = got.step ? got.step.label.replace(/^agent: /, "") : label;
      const undo = got.step ? `Undo step ${got.step.id}: call undo with step ${got.step.id} to revert it. ` : "";
      const note = got.note ? `${got.note}${/[.!?]$/.test(got.note) ? "" : "."} ` : "";
      return text(`${said}. ${undo}${note}Check it with show_moment.`);
    } catch (err) {
      if (err instanceof WindowError && err.status === 409) {
        const first = err.message.split(". ")[0].replace(/\.$/, "");
        return fail(`${first}: a film file changed since the film you read was built (the user, or another edit); nothing was written. Wait a moment, read film_summary and the file again, then repeat the edit if it still applies.`);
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
    description: "Open requests. Unsent drafts show only id, kind and status. Works from files when the window is closed.",
    inputSchema: { stage: z.enum(["draft", "submitted", "taken"]).optional().describe("Only this stage.") },
    annotations: READ,
  }, async ({ stage }) => guard(async () => {
    try {
      const got = await win<{ requests: Request[] }>("GET", `/api/v1/requests${stage ? `?stage=${stage}` : ""}`);
      return text(json(forAgent(got.requests)));
    } catch (err) {
      if (!(err instanceof WindowClosedError)) throw err;
      return text(`${FROM_FILES}\n${json(forAgent(listRequests(projectDir, { status: "open", ...(stage ? { stage } : {}) })))}`);
    }
  })());

  server.registerTool("library_search", {
    description: "Find Library items (effects, graphics, portals, movement, backgrounds) by words. Returns each match's exact example line and its settings. Works from files when the window is closed.",
    inputSchema: { words: z.string().min(1).describe('For example "dissolve" or "ticker sign".') },
    annotations: READ,
  }, async ({ words }) => guard(async () => {
    let entries: LibraryItem[];
    let closed = false;
    try {
      entries = (await win<{ entries: LibraryItem[] }>("GET", "/api/library")).entries;
    } catch (err) {
      if (!(err instanceof WindowClosedError)) throw err;
      closed = true;
      entries = await libraryFromFiles(projectDir);
    }
    const found = searchLibrary(entries, words);
    const prefix = closed ? FROM_FILES + "\n" : "";
    return text(found.length ? prefix + json(found) : `${prefix}No Library item matches "${words}". Try one word.`);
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
    description: "Take the oldest submitted request (the user's note or Library drop): its text, time, clicked point, the Library item and example line, what the film has active then, and a still of the preview. The same take again returns the same request until you close it. A request taken by a session that has ended comes first, with its earlier edits: it is yours now. If nothing is submitted it says how many drafts are unsent: ask the user before submitting them.",
    annotations: SAFE_WRITE,
  }, guard(async () => {
    const caller = await callerOrFail();
    const got = await win<TakeAnswer>("POST", "/api/v1/requests/take", { caller });
    if ("none" in got) {
      const lines = [got.unsent > 0
        ? `Nothing submitted. The user has ${got.unsent} draft${got.unsent === 1 ? "" : "s"} not sent yet: tell them, and call submit_drafts only after they say yes.`
        : "Nothing submitted."];
      if (Array.isArray(got.held)) {
        // Take hands this caller its own request first and adopts any whose session has ended, so these are held by
        // sessions the window heard from lately: another agent's, or this agent's own from before a restart or resume
        // (killed before it could check out, it counts as gone 45 s after its last sign of life).
        const live = got.held.filter((h) => h.connected).map((h) => h.id);
        const unheard = got.held.filter((h) => !h.connected).map((h) => h.id);
        if (live.length) {
          const one = live.length === 1;
          const it = one ? "it" : "them";
          lines.push(`${one ? `Request ${live[0]} is` : `Requests ${live.join(", ")} are`} taken by another session the window heard from in the last 45 s, so take_request will not hand ${it} out. If you took ${it} yourself before a restart or resume, finish ${it} and close ${it} with close_request: ${one ? "it is" : "they are"} handed to you once that session has ended. Otherwise another agent is working on ${it}: do not give ${it} back; ask the user.`);
        }
        if (unheard.length) {
          const one = unheard.length === 1;
          lines.push(`${one ? `Request ${unheard[0]} is` : `Requests ${unheard.join(", ")} are`} taken by a session the window has not heard from since it started. If that session has ended, take_request hands ${one ? "it" : "them"} to you with ${one ? "its" : "their"} earlier edits once the window has been up a minute: call take_request again in a minute.`);
        }
      } else {
        // An older window names no holders and adopts nothing: any request still taken belongs to an earlier session or another agent.
        const stuck = await win<{ requests: { id: string }[] }>("GET", "/api/v1/requests?stage=taken").then((r) => r.requests.map((x) => x.id), () => []);
        if (stuck.length) {
          const one = stuck.length === 1;
          lines.push(`${one ? `Request ${stuck[0]} is` : `Requests ${stuck.join(", ")} are`} still taken by an earlier session (or another agent), so take_request will not hand ${one ? "it" : "them"} out. If that session has ended, call give_back_request with ${one ? `id "${stuck[0]}"` : "each id"}, then take_request again.`);
        }
      }
      return text(lines.join(" "));
    }
    const { still, ...rest } = got;
    const content: Content[] = [{ type: "text", text: json(rest) }];
    if (got.adopted) {
      const id = (got.request as { id?: string }).id;
      content.push({ type: "text", text: `Request ${id} was taken by a session that has ended; it is yours now, with its earlier edits. Read the film files again before you carry on: they may hold that session's work.` });
    }
    if (still && "jpeg" in still) content.push(jpeg(still.jpeg), { type: "text", text: stillCaption("Still of the preview", still) });
    else if (still) content.push({ type: "text", text: `No still: ${still.error}` });
    return { content };
  }));

  server.registerTool("direct_walk", {
    description: "Edit a taken direction on the captured single-place walk. Set the speed (m/s) arriving at a PATH waypoint, a LOOKS key's offset and duration (seconds) with optional existing target, or add a warm grade (0 to 1) fading in at the requested moment. Indices start at zero. Read blocking.ts first. Check the rebuilt film before closing. Stale directions require a fresh anchor.",
    inputSchema: { id: requestId, ...directionFields },
    annotations: SAFE_WRITE,
  }, async ({ id, ...edit }) => guard(async () => {
    const caller = await callerOrFail();
    return text(json(await win("POST", `/api/v1/requests/${id}/direct`, { caller, edit })));
  })());

  server.registerTool("give_back_request", {
    description: "Give a request you took back to submitted, untouched, when you cannot do it. Safe to repeat.",
    inputSchema: { id: requestId },
    annotations: IDEMPOTENT,
  }, async ({ id }) => guard(async () => text(json(await win("POST", `/api/v1/requests/${id}/give-back`, {}))))());

  server.registerTool("close_request", {
    description: "Close a request you took, with a one-line reply for the user. Your film-file writes since the take become one undo step the user can reverse. Closing twice with the same reply is fine. A request taken by a session that has ended (your own, before a restart or resume) is yours to close: its earlier edits go in the same step. If the window still counts that session as live, this waits up to a minute for it.",
    inputSchema: { id: requestId, reply: z.string().min(1).describe("One line saying what you did.") },
    annotations: IDEMPOTENT,
  }, async ({ id, reply }) => guard(async () => {
    const caller = await callerOrFail();
    // A monotonic clock: a system clock set back during the wait must not stretch it.
    const { everyMs, forMs, now = () => performance.now() }: NonNullable<ToolOptions["closeRetry"]> = o.closeRetry ?? CLOSE_RETRY;
    const until = now() + forMs;
    let got: { adopted?: boolean };
    for (;;) {
      try {
        got = await win<{ adopted?: boolean }>("POST", `/api/v1/requests/${id}/close`, { caller, reply });
        break;
      } catch (err) {
        // Only another session's hold is waited out: if that session goes quiet meanwhile, the close adopts the request.
        if (!(err instanceof WindowError && err.status === 409 && / is taken by another caller/.test(err.message))) throw err;
        if (now() >= until) {
          return fail(`${err.message.replace(/[.\s]+$/, "")}. If you took it yourself before a restart or resume, close it again in a minute; otherwise another agent is working on it: do not give it back; ask the user.`);
        }
        await sleep(everyMs);
      }
    }
    const answer: Result = text(json(got));
    if (got.adopted) answer.content.push({ type: "text", text: `Request ${id} was taken by a session that has ended; you closed it, and its earlier edits are in the same undo step.` });
    return answer;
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
    const got = await win<Still>("POST", "/api/v1/still", t === undefined ? {} : { t });
    return {
      content: [jpeg(got.jpeg), { type: "text" as const, text: stillCaption("Still", got) }],
      ...(got.provisional && { structuredContent: { provisional: true } }),
    };
  })());

  server.registerTool("set_value", {
    description: "Set one value in a film entry (for example an effect's speed). Undo reverts it. Read film_summary and the file right before: refs are positions in the film you read. If a film file changed since that film was built, the edit is refused and nothing is written.",
    inputSchema: { ref: entryRef, path: pathSchema, value: z.json() },
    annotations: SAFE_WRITE,
  }, async ({ ref, path, value }) => guard(() =>
    edit({ op: { op: "set", ref: ref as EntryRef, path, value: value as JsonValue } }, `Set ${ref.list} ${path.join(".")}`))());

  server.registerTool("retime", {
    description: "Move a timeline block's start or end, or the whole block, to a time in seconds. Ties to a stop are kept. It is one change and one undo step, even when it writes two values. Read film_summary right before: refs are positions.",
    inputSchema: {
      ref: entryRef,
      edge: z.enum(["move", "start", "end"]).describe("move: the whole block; start; end."),
      t: z.number().min(0).describe("The new time in seconds."),
    },
    annotations: SAFE_WRITE,
  }, async ({ ref, edge, t }) => guard(async () => {
    const film = await win<FilmDoc>("GET", "/api/film");
    // The versions the film was built from: if a film file is newer than this film the edit is a 409, never an overwrite.
    const base: Versions = film.sourceVersions ?? await win<Versions>("GET", "/api/v1/versions");
    const segs = film.timeline.rows.flatMap((r) => (r.kind === "segments" ? r.segments : []))
      .filter((s) => s.draftId === undefined && s.ref && editRefOk(ref) && sameRef(s.ref, ref as EntryRef));
    const seg = segs.find((s) => s.fxIndex === undefined) ?? segs[0];
    if (!seg) return fail("No block on the timeline has that ref: read film_summary for the refs.");
    const ops = retimeOps(seg, stopsOf(film), edge, t);
    if (!ops.length) return fail(`That block's ${edge} cannot be moved by time (it may be tied by wake, or have no stored end). Use set_value on the field, or ask the user.`);
    return edit(ops.length === 1 ? { op: ops[0] } : { ops }, `Moved ${seg.label} ${edge} to ${t} s`, base);
  })());

  server.registerTool("history", {
    description: "The newest steps of the film files' undo history, newest first: id, who made it (agent, window or outside), what it did, and the request it closed. Use it to find the step id for undo.",
    inputSchema: { limit: z.number().int().min(1).max(50).optional().describe("How many steps; 10 when left out.") },
    annotations: READ,
  }, async ({ limit }) => guard(async () => {
    const { steps } = await win<{ steps: HistoryStep[] }>("GET", `/api/v1/history?limit=${limit ?? 10}`);
    return text(steps.length ? json(steps.map(({ id, at, who, label, requestId }) => ({ id, at, who, label, requestId }))) : "The history is empty.");
  })());

  server.registerTool("undo", {
    description: "Undo one step of the film files, by id: the id from \"Undo step N\" after your own edit, or from history. Safe to repeat: a step already undone answers so and undoes nothing else. Only the newest step can be undone. It refuses a step that is not yours (made by the user or outside the window) unless the user asked you to undo it: then set userAsked true. Undoing a closed request's step reopens that request.",
    inputSchema: {
      step: z.number().int().min(1).describe("The step id."),
      userAsked: z.boolean().optional().describe("True only when the user asked you to undo this step, though it is not yours."),
    },
    annotations: SAFE_WRITE,
  }, async ({ step, userAsked }) => guard(async () => {
    const { steps } = await win<{ steps: HistoryStep[] }>("GET", "/api/v1/history?limit=20");
    const found = steps.find((s) => s.id === step);
    if (!found && step > (steps[0]?.id ?? 0)) {
      return text(`Step ${step} is not in the history: it is already undone, or the id is wrong. Nothing was undone; read history for the ids.`);
    }
    if (found && userAsked !== true) {
      const mine = found.who === "agent" || own.get(found.id) === found.at;
      if (!mine) {
        return fail(`Step ${step} ("${found.label}") was made by ${found.who === "outside" ? "a change outside the window" : "the user in the window"}, not by you. Ask the user; if they want it undone, call undo again with userAsked true.`);
      }
    }
    const got = await win<{ step: HistoryStep | null; note?: string }>("POST", "/api/v1/undo", { step, wait: true });
    if (!got.step) return text(got.note ?? `Step ${step} is already undone.`);
    own.delete(got.step.id);
    return text(`Undid step ${got.step.id} (${got.step.who}): ${got.step.label}. ${got.note ?? ""}`.trim());
  })());

  server.registerTool("delete_entry", {
    description: "Delete a film entry (an effect, graphic, look...). Ask the user first. Undo restores it. Refs are positions in the film you read: if a film file changed since that film was built (a delete just made, too), it is refused and nothing is deleted.",
    inputSchema: { ref: entryRef },
    annotations: DESTRUCTIVE,
  }, async ({ ref }) => guard(() => edit({ op: { op: "delete", ref: ref as EntryRef } }, `Deleted ${ref.list}`))());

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

const searchLibrary = (entries: LibraryItem[], words: string) => {
  const wanted = words.toLowerCase().split(/\s+/).filter(Boolean);
  return entries.map((e) => {
    const hay = `${e.group} ${e.id} ${e.name} ${e.description} ${(e.modeGroups ?? []).flatMap((g) => [g.family, ...g.modes.map((m) => m.id + " " + m.label)]).join(" ")}`.toLowerCase();
    const name = `${e.id} ${e.name}`.toLowerCase();
    const hits = wanted.filter((w) => hay.includes(w));
    return { e, score: hits.length === wanted.length ? hits.length * 2 + wanted.filter((w) => name.includes(w)).length : 0 };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, 5)
    .map(({ e }) => ({ group: e.group, id: e.id, name: e.name, description: e.description, example: e.example, settings: e.settings }));
};

/** The Library as the window would list it, built from the catalog on disk (and film.json for the film's own rows when it exists). */
const libraryFromFiles = async (projectDir: string): Promise<LibraryItem[]> => {
  const lib = await import("../src/library.mts");
  try {
    return lib.libraryForFilm(filmFromFile(projectDir)).entries as unknown as LibraryItem[];
  } catch {
    return lib.readCatalog() as unknown as LibraryItem[];
  }
};

type LibraryItem = {
  group: string; id: string; name: string; description: string; example: string;
  settings: { name: string; type: string; default: string; description: string }[];
  modeGroups?: { family: string; modes: { id: string; label: string }[] }[];
};
type TakeAnswer =
  | { none: true; unsent: number; held?: { id: string; connected: boolean }[] }
  | { request: unknown; context: unknown; still?: Still | { error: string }; adopted?: boolean };
