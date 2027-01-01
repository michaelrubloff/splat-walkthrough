import type { Direction, NewDraft } from "../drafts.mts";
import type { FilmDoc, Segment } from "../film-types.ts";
import type { Request } from "../requests.mts";
import type { AgentConnection } from "./agentBar.ts";
import { createDraft, fetchCompletedDirections, giveBackRequest, patchDraft, submitRequests, withdrawRequest } from "./apiV1.ts";
import { noteAt } from "./noteData.ts";

type Current = {
  film: FilmDoc | null; frame: number; loop: [number, number] | null;
  selected: Segment | null; point: NewDraft["point"]; look: string | null;
};
export type DirectionOptions = {
  current(): Current;
  pause(): Promise<void>;
  show(frame: number): Promise<void>;
  still(frame: number): Promise<string>;
  refresh(): Promise<void>;
};
type Snapshot = NewDraft & { direction: Direction };
type Saved = Request & { direction: Direction };
type Status = (msg: string | null, kind?: "ok" | "note" | "error") => void;

export function captureDirection(now: Current, key: string): Snapshot {
  const { film, frame, selected, point, look, loop } = now;
  if (!film) throw new Error("Wait for the film to load.");
  const base = noteAt(film, frame);
  const selectedHere = selected && selected.draftId === undefined && selected.t0 <= base.t && base.t < selected.t1 ? selected : null;
  const stop = /^stop (\d+)$/i.exec(base.active.walk ?? "");
  const walk = film.timeline.rows.find(r => r.id === "walk");
  const span = walk?.kind === "segments" && walk.segments.find(s => s.label === base.active.walk);
  const fps = film.timeline.fps;
  const last = film.timeline.frames - 1;
  // Timeline segments are half-open in seconds. Request ranges include both frame indices.
  const range: Direction["range"] = loop && frame >= loop[0] && frame <= loop[1]
    ? [Math.max(0, loop[0]), Math.min(last, loop[1])]
    : selectedHere ? [Math.max(0, Math.ceil(selectedHere.t0 * fps)), Math.min(last, Math.ceil(selectedHere.t1 * fps) - 1)] : null;
  return {
    key, item: null, cue: null, text: "", point: structuredClone(point),
    t: base.t, frame: base.frame, where: base.where, active: base.active,
    anchor: stop && span ? { a: ["arr", Number(stop[1])], o: base.t - span.t0 } : null,
    direction: {
      fps, range, selection: selectedHere?.label.slice(0, 256) ?? null, look, looking: base.looking,
      sourceVersions: { ...film.sourceVersions }, sceneKey: film.sceneKey,
      walkKey: film.walkKey, scanStamps: { ...film.scanStamps },
    },
  };
}

export function sameAnchor(d: Direction, film: FilmDoc | null): boolean {
  return !!film && d.fps === film.timeline.fps && d.walkKey === film.walkKey && d.sceneKey === film.sceneKey &&
    JSON.stringify(d.scanStamps) === JSON.stringify(film.scanStamps) &&
    Object.entries(d.sourceVersions).every(([path, value]) => film.sourceVersions?.[path as keyof typeof d.sourceVersions] === value);
}

function sameResult(r: Saved, film: FilmDoc | null) {
  if (!film || !r.change) return false;
  const sourceVersions = { ...r.direction.sourceVersions, "src/blocking.ts": r.change.version };
  return sameAnchor({ ...r.direction, sourceVersions, walkKey: film.walkKey }, film);
}

export function directionState(r: Saved, film: FilmDoc | null, connected: boolean): string {
  if (r.status === "done") {
    const current = sameResult(r, film);
    return (current ? "Review" : "Reply") + " · " + (r.reply || "Check the result");
  }
  if (r.change) return sameResult(r, film)
    ? "Updated film · waiting for review" : "Saved · waiting for the updated film";
  if (!sameAnchor(r.direction, film)) return "Film changed · check the anchor before editing";
  if (r.stage === "taken") return connected ? "Picked up · agent working" : "Picked up · connection lost";
  if (r.stage === "submitted") return "Submitted · awaiting pickup";
  return "Private draft";
}

function style(root: HTMLElement) {
  const sheet = document.createElement("style");
  sheet.textContent = `
    .direction-bar { display:grid; grid-template-columns:auto minmax(0,1fr) auto; gap:4px 8px }
    .direction-bar .btn { white-space:nowrap; padding:5px 9px }
    .direction-bar .agent-bar-at-wrap { min-width:0 }
    .direction-bar .agent-bar-at { font-size:13px; padding:5px 9px }
    .direction-bar .agent-bar-undo { max-width:clamp(92px,14vw,195px) }
    .direction-bar .direction-here { max-width:22vw; color:#a6d4ff; background:#182a40; border-color:#365578 }
    .direction-bar .direction-here[data-stale=true] { color:#ffcd79; border-color:#9e712c }
    .direction-info { display:flex; align-items:center; gap:9px; grid-column:1/-1; font-size:12px; color:#aeb8c7; min-width:0 }
    .direction-info .agent-bar-connection { display:block; color:#aeb8c7 }
    .direction-info > *, .direction-here { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
    .direction-info button { border:0; padding:0; color:#98cbff; font:inherit; background:none; cursor:pointer; flex:none }
    .direction-info button:hover { text-decoration:underline }
    .direction-info .direction-state { flex:1; color:#a6dfc9; text-align:left }
    .direction-info .direction-state[data-stage=draft] { color:#d0d8e5 }
    .direction-info .direction-state[data-stage=submitted] { color:#f3ce84 }
    .direction-info .agent-bar-status[data-kind=error] { flex:1 0 40% }
    .direction-dialog { max-width:min(94vw,1280px); max-height:88vh; color:#e6edf8; background:#161b24; border:1px solid #48576c; border-radius:8px }
    .direction-dialog::backdrop { background:#04070bc9 }
    .direction-dialog p { white-space:pre-wrap; overflow-wrap:anywhere; max-width:85ch; line-height:1.5 }
    .direction-dialog figure { margin:0; flex:1; min-width:0 }
    .direction-dialog figcaption { margin:6px 0; font-weight:600 }
    .direction-dialog img { width:100%; max-height:62vh; object-fit:contain }
    .direction-dialog .btn { margin-right:6px }
    .direction-dialog .matched { display:flex; gap:14px }
    @media(max-width:900px) { .direction-bar .btn { padding:4px 6px } .direction-bar .agent-bar-undo { max-width:74px } }
  `;
  root.append(sheet);
}

/** The input remains local until the user saves it, and only Send submits this one id. */
export function attachDirections(o: DirectionOptions, root: HTMLElement, input: HTMLInputElement,
    connection: HTMLElement, statusEl: HTMLElement, submit: HTMLButtonElement, status: Status) {
  root.classList.add("direction-bar");
  style(root);
  input.placeholder = "Direct this moment… e.g. slow the turn, or use @Library";
  input.setAttribute("aria-label", "Direct this moment");
  input.title = "Enter saves a private draft. Send submits just this direction. @ opens a Library draft.";
  const button = (label: string, name: string) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = name;
    b.textContent = label;
    return b;
  };
  const here = button("Here", "btn direction-here");
  const save = button("Draft", "btn direction-save");
  const send = button("Send", "btn btn-primary direction-send");
  const state = button("", "direction-state");
  const edit = button("Edit", "direction-edit");
  const copy = button("Copy", "direction-copy");
  const compare = button("Compare", "direction-compare");
  const info = document.createElement("div");
  info.className = "direction-info";
  state.setAttribute("aria-live", "polite");
  state.title = "See the direction, location and reply";
  copy.title = "Copy only this direction for your assistant";
  save.title = "Save this private draft (Enter)";
  submit.classList.remove("btn-primary");
  submit.title = "Submit every saved draft and note";
  submit.before(save, send);
  info.append(state, edit, compare, copy, statusEl, connection);
  root.prepend(here);
  root.append(info);

  let frozen: Snapshot | undefined;
  let editing: string | undefined;
  let focused: string | undefined;
  let ready = false, busy = false, online = false, hasSaved = false;
  let requestSeq = 0;
  let storageKey: string | undefined;
  let open: Saved[] = [], done: Saved[] = [];
  const pictures = new Map<string, string>();
  const remember = (id: string, jpeg?: string) => {
    if (!jpeg) return;
    pictures.set(id, jpeg);
    if (pictures.size > 12) pictures.delete(pictures.keys().next().value!);
  };
  let before: Promise<string | undefined> | undefined;
  const current = () => {
    const saved = [...open, ...done].find(r => r.id === focused);
    return saved ?? open.at(-1) ?? done.at(-1);
  };
  const isAt = () => input.value.trimStart().startsWith("@") && !editing;
  const persist = () => {
    if (!storageKey) return;
    try {
      if (input.value) sessionStorage.setItem(storageKey, JSON.stringify({ text: input.value, frozen, editing }));
      else sessionStorage.removeItem(storageKey);
    } catch { /* A storage restriction must not disable editing. */ }
  };
  const fail = (err: unknown) => status(err instanceof Error ? err.message : String(err), "error");
  const run = (f: () => Promise<void>) => {
    if (busy || !ready) return;
    busy = true;
    status(null);
    sync();
    void f().catch(fail).finally(() => { busy = false; sync(); });
  };
  const clear = () => {
    input.value = "";
    editing = undefined;
    frozen = undefined;
    before = undefined;
    persist();
  };
  const pin = () => {
    const now = o.current();
    frozen = captureDirection(now, "direction-" + crypto.randomUUID());
    const frame = frozen.frame;
    before = o.pause().then(() => o.current().frame === frame ? o.still(frame) : undefined).catch(() => undefined);
  };
  const plain = () => !!input.value.trim() && !isAt();
  const sync = () => {
    const now = ready ? o.current() : null;
    const frame = frozen?.frame ?? now?.frame;
    const span = frozen?.direction.range;
    const point = frozen?.point || (!frozen && now?.point);
    const place = span ? " · " + span.join("–") : frozen?.active.walk ? " · " + frozen.active.walk : "";
    const stale = frozen && !sameAnchor(frozen.direction, now?.film ?? null);
    const hereText = frame === undefined ? "Here" : (stale ? "Recheck " : "Here · ") + "f" + frame + place + (point ? " · pin" : "");
    if (here.textContent !== hereText) here.textContent = hereText;
    here.dataset.stale = String(!!stale);
    here.title = hereText + " — click to use the current frame, loop and picked point";
    const r = current();
    const draft = r?.status === "open" && r.stage === "draft";
    const saving = plain();
    const locked = !ready || busy;
    // The bulk action submits existing drafts only. Hide it while composing to
    // avoid sending other instructions when the user means this new line.
    submit.hidden = !!input.value || !hasSaved;
    here.disabled = locked;
    save.disabled = locked || !input.value.trim();
    save.textContent = editing ? "Save" : "Draft";
    send.textContent = !saving && draft ? "Send " + r.id : "Send";
    send.title = saving ? "Send only this direction" : draft ? "Send only " + r.id : "Type a direction to send";
    send.disabled = locked || isAt() || (!saving && !draft);
    edit.hidden = !draft || saving;
    copy.hidden = !r && !saving;
    compare.hidden = !r || r.status !== "done" || !pictures.has(r.id) || r.direction.look !== now?.look || !sameResult(r, now?.film ?? null);
    state.hidden = !r;
    if (r) {
      state.dataset.stage = r.status === "done" ? "done" : r.stage;
      const label = r.id + " · f" + r.frame + " · " + directionState(r, now?.film ?? null, online) +
        (r.status === "done" ? "" : " · " + r.text);
      if (state.textContent !== label) state.textContent = state.title = label;
    }
    input.disabled = locked;
  };

  const saveOrSend = (submitOne: boolean) => run(async () => {
    let r = current();
    if (plain()) {
      if (!frozen) pin();
      const draft = { ...frozen!, text: input.value.trim() };
      const { key: _key, ...patch } = draft;
      const created = editing ? await patchDraft(editing, patch) : await createDraft(draft);
      if (!created.direction || created.text !== draft.text) throw new Error("The saved draft changed. Edit it and check the words.");
      r = created as Saved;
      focused = r.id;
      if (before) {
        pictures.delete(r.id);
        remember(r.id, await before);
      }
      clear();
    }
    if (!r) return;
    if (submitOne && r.stage === "draft" && r.status === "open") {
      const film = o.current().film;
      if (!sameAnchor(r.direction, film)) {
        await o.refresh();
        throw new Error("Film changed. Edit this draft and click Here to confirm the new anchor.");
      }
      // A restored draft can recover a thumbnail from this exact frame, but
      // capturing one must never silently seek or replace a newer picture.
      if (!pictures.has(r.id) && o.current().frame === r.frame && r.direction.look === o.current().look) {
        remember(r.id, await o.still(r.frame).catch(() => undefined));
      }
      try { await submitRequests([r.id]); }
      finally { await o.refresh(); }
    } else await o.refresh();
  });

  function dialog(title: string) {
    const box = document.createElement("dialog");
    box.className = "direction-dialog";
    const h = document.createElement("h3");
    h.textContent = title;
    const close = button("Close", "btn");
    close.style.float = "right";
    close.onclick = () => box.close();
    box.append(close, h);
    document.body.append(box);
    box.onclose = () => box.remove();
    return box;
  }

  const describe = (r: Snapshot | Saved) =>
    "Frame " + r.frame + " · " + r.t.toFixed(2) + " s" +
    (r.direction.range ? " · frames " + r.direction.range.join("–") : "") +
    (r.active.walk ? " · " + r.active.walk : "") +
    (r.point ? " · picked world point " + r.point.world.map(n => n.toFixed(2)).join(", ") : "") +
    (r.direction.look ? " · previewing " + r.direction.look : "") +
    "\n" + r.text;

  input.addEventListener("input", () => {
    if (!input.value) clear();
    if (!frozen && plain()) pin();
    persist();
    sync();
  });
  input.addEventListener("keydown", event => {
    if (event.key === "Escape" && editing) { clear(); sync(); }
  });
  here.onclick = () => { pin(); persist(); input.focus(); sync(); };
  save.onclick = () => isAt() ? input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" })) : saveOrSend(false);
  send.onclick = () => saveOrSend(true);
  edit.onclick = () => {
    const r = current();
    if (!r || input.value.trim()) return;
    editing = focused = r.id;
    input.value = r.text;
    const { text, frame, t, anchor, where, point, active, direction } = r;
    frozen = { text, frame, t, anchor, where, point, active, direction, cue: null, item: null };
    persist();
    input.focus();
    sync();
  };
  copy.onclick = () => run(async () => {
    const r = plain() && frozen ? { ...frozen, text: input.value } : current();
    if (!r) return;
    const text = describe(r);
    try {
      await navigator.clipboard.writeText(text);
      status("Copied direction", "ok");
    } catch {
      const box = dialog("Copy this direction");
      const field = document.createElement("textarea");
      field.value = text;
      field.rows = 5;
      field.cols = 65;
      box.append(field);
      box.showModal();
      field.select();
    }
  });
  state.onclick = () => {
    const box = dialog("Directions");
    const seen = new Set<string>();
    for (const r of [current(), ...open.slice().reverse(), ...done.slice().reverse()]) {
      if (!r || seen.has(r.id)) continue;
      seen.add(r.id);
      const p = document.createElement("p");
      p.textContent = r.id + " · " + directionState(r, o.current().film, online) + "\n" + describe(r);
      const show = button("Show frame " + r.frame, "btn");
      show.onclick = () => { focused = r.id; box.close(); sync(); run(() => o.show(r.frame)); };
      box.append(p, show);
      if (r.status === "open" && r.stage === "submitted") {
        const withdraw = button("Withdraw", "btn");
        withdraw.onclick = () => run(async () => { await withdrawRequest(r.id); await o.refresh(); box.close(); });
        box.append(withdraw);
      }
      if (r.status === "open" && r.stage === "taken" && !online && !r.change) {
        const release = button("Return to submitted", "btn");
        release.onclick = () => run(async () => { await giveBackRequest(r.id); await o.refresh(); box.close(); });
        box.append(release);
      }
    }
    box.showModal();
  };
  compare.onclick = () => run(async () => {
    const r = current();
    if (!r || !pictures.has(r.id)) return;
    await o.show(r.frame);
    const after = await o.still(r.frame);
    if (!sameResult(r, o.current().film) || r.direction.look !== o.current().look) throw new Error("The film changed. Check the current frame.");
    const box = dialog("Frame " + r.frame + " · " + r.t.toFixed(2) + " s");
    const pair = document.createElement("div");
    pair.className = "matched";
    for (const [label, src] of [["Before", pictures.get(r.id)!], ["Current preview", after]]) {
      const figure = document.createElement("figure");
      const caption = document.createElement("figcaption");
      const image = document.createElement("img");
      caption.textContent = image.alt = label;
      image.src = src;
      figure.append(caption, image);
      pair.append(figure);
    }
    const reply = document.createElement("p");
    reply.textContent = r.reply;
    box.append(pair, reply);
    box.showModal();
  });

  // A calibration can cause Review to reload. Keep unsaved words only in this
  // tab, scoped to the local project's identity. Never reanchor on restore.
  void fetch("api/v1/hello", { cache: "no-store" }).then(async response => {
    if (!response.ok) return;
    const { projectDir } = await response.json() as { projectDir: string };
    if (!projectDir) return;
    storageKey = "walk-direction:" + projectDir;
    if (input.value) return persist();
    const raw = sessionStorage.getItem(storageKey);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (typeof saved.text !== "string" || saved.text.length > 4000) return;
    if (saved.frozen && (!saved.frozen.direction?.sourceVersions || !saved.frozen.active)) return;
    input.value = saved.text;
    editing = typeof saved.editing === "string" && /^d[1-9]\d*$/.test(saved.editing) ? saved.editing : undefined;
    frozen = saved.frozen;
    sync();
  }).catch(() => {});
  return {
    clear,
    enter: () => {
      if (!plain()) return false;
      saveOrSend(false);
      return true;
    },
    sync: (enabled: boolean, c: AgentConnection) => {
      ready = enabled;
      online = c.connected;
      sync();
    },
    requests: (requests: Request[]) => {
      const seq = ++requestSeq;
      hasSaved = requests.some(r => r.status === "open" && r.stage === "draft");
      open = requests.filter((r): r is Saved => !!r.direction);
      done = done.filter(r => !open.some(x => x.id === r.id));
      sync();
      void fetchCompletedDirections().then(rows => {
        if (requestSeq !== seq) return;
        done = rows.filter((r): r is Saved => !!r.direction);
        sync();
      }).catch(() => {});
    },
  };
}
