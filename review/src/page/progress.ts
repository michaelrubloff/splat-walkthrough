import type { WalkProgress } from "../progress.mts";

type Preview = "ready" | "loading" | "failed";
type Point = { world: [number, number, number] };
type Progress = WalkProgress & {
  route?: {
    state: "idle" | "planning" | "validating" | "blocked" | "proposal" | "ready" | "edited" | "stale";
    message: string;
    id?: string;
    details?: string[];
  };
};

export function progressLine(p: Progress, preview: Preview): string {
  if (p.invalidBrief || (p.brief?.duration ?? 0) > 120) return "Check brief";
  if (!p.linked) return "Check scan link";
  if (preview === "failed") return "Preview needs attention";
  if (preview === "loading") return "Loading preview";
  if (!p.calibrated) return "Calibration needed";
  if (p.unsupported) return "Single room required";
  if (!p.brief) return "Check brief";
  if (!p.signature) return "Check survey";
  if (!p.inspectionComplete) {
    if (p.uncertain) return "Recheck " + p.uncertain + " uncertain view" + (p.uncertain === 1 ? "" : "s");
    return p.views ? "Inspected " + p.reviewed + " of " + p.views + " views" : "Survey views needed";
  }
  if (p.staleAnchors) return "Recheck landmarks";
  if (p.missing.length) return "Locate “" + p.missing[0] + "”";
  if (!p.canPlan) return "Check brief";
  return ({
    idle: "Survey complete", planning: "Planning walk", validating: "Checking camera path",
    blocked: "Walk needs attention", proposal: "Review proposed walk", ready: "Measured walk ready",
    edited: "Walk edited", stale: "Recheck walk",
  })[p.route?.state ?? "idle"];
}

export function phaseTone(preview: Preview, warning: boolean, compact: boolean) {
  return warning || preview === "failed" ? "warning" : compact ? "ready" : "normal";
}

const styles = [
  "#walk-ribbon{flex:none;position:relative;display:flex}",
  "#walk-ribbon:has(#walk-progress:not([hidden])) #timeline-intro{padding-right:0;gap:4px;border:none}",
  "#walk-ribbon:has(#walk-progress:not([hidden])) #timeline-intro span{font-size:0}",
  "#walk-ribbon:has(#walk-progress:not([hidden])) #timeline-intro strong{font-size:12px;margin:0}",
  "#walk-ribbon:has(#walk-progress:not([hidden])) #timeline-intro kbd{display:none}",
  "#walk-ribbon:has(#walk-progress[hidden]) #timeline-intro{flex:auto}",
  "#walk-progress:not([hidden]){flex:1;display:flex;align-items:center;gap:10px;min-width:0;padding:4px 14px;background:#1b3046;color:#daeafa}",
  "#walk-progress[hidden],#walk-progress [hidden]{display:none}",
  "#walk-progress[data-compact=true]{padding-block:1px;background:#161f2b}",
  "#walk-summary,#walk-phase{border:none;background:none;color:inherit;text-align:left;cursor:pointer;font:inherit;padding:2px 0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
  "#walk-summary{flex:1} #walk-summary b{margin-right:8px;color:#9dceff}",
  "#walk-phase{font-size:12px;font-weight:600;color:#a8d4ff;max-width:52%}",
  "#walk-phase[data-tone=warning],#walk-warning{color:#ffda84} #walk-phase[data-tone=ready][data-warn=false]{color:#8be0ad}",
  "#walk-phase:after{content:' ▾'} #walk-phase[aria-expanded=true]:after{content:' ▴'}",
  "#walk-details{position:absolute;right:12px;top:100%;padding:12px 16px;z-index:20;width:min(460px,95vw);max-height:min(74vh,100vh - 180px);overflow:auto;overflow-wrap:anywhere;font-size:13px;line-height:1.45;background:#192331;border:1px solid #455d79;border-radius:0 0 8px 8px;box-shadow:0 8px 30px #0008}",
  "#walk-details p,#walk-details ul{margin:6px 0 10px} #walk-details ul{padding-left:18px;color:#c0d4eb}",
  "#walk-details select{padding:4px;max-width:70%;color:inherit;background:#111923;border:1px solid #526781;border-radius:4px}",
  "#walk-details b{color:#9dceff} #walk-close{float:right}",
  "#walk-actions{display:flex;justify-content:space-between;align-items:center;gap:10px;border-top:1px solid #344760;margin-top:10px;padding-top:8px}",
  "#stage.walk-picking{outline:2px solid #ffda84} #stage.walk-picking canvas{cursor:crosshair}",
].join("\n");

const controls = [
  '<button id="walk-summary" type="button" aria-controls="walk-details"><b>Brief</b><span></span></button>',
  '<button id="walk-phase" type="button" aria-controls="walk-details"></button>',
  '<button id="walk-mark" class="btn" hidden>Mark in preview</button>',
  '<button id="walk-confirm" class="btn btn-primary" hidden>Confirm point</button>',
  '<button id="walk-cancel" class="btn" hidden>Cancel</button>',
  '<button id="walk-plan" class="btn btn-primary" hidden>Plan walk</button>',
  '<div id="walk-details" hidden><button id="walk-close" class="btn">Close</button>',
  '<b>Brief</b><p id="walk-brief"></p><b>Project</b><ul id="walk-stages"></ul>',
  '<div id="walk-anchors"><select id="walk-name" aria-label="Landmark"></select> <button id="walk-replace" class="btn">Mark in preview</button></div>',
  '<p id="walk-warning"></p><div id="walk-actions"><b>Walk</b>',
  '<button id="walk-apply" class="btn btn-primary" hidden>Use proposed walk</button>',
  '<button id="walk-replan" class="btn" hidden>Plan another walk</button></div>',
  '<p id="walk-result"></p><ul id="walk-metrics"></ul>',
  '<small>Local preview only · Separate reviews for people, motion, sound and delivery</small></div>',
].join("");

async function request(path: string, body?: unknown) {
  const res = await fetch("api/" + path, {
    cache: "no-store", signal: AbortSignal.timeout(12000),
    ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const result = await res.json();
  if (!res.ok) throw Error(result.error || "Review could not complete this step. Try again.");
  return result;
}

export function bindProgress(options: {
  preview: () => Preview;
  markPoint: (point: Point | null) => void;
  pick: (clientX: number, clientY: number) => Promise<Point | null>;
}): void {
  const intro = document.getElementById("timeline-intro");
  const stage = document.getElementById("stage");
  if (!intro || !stage) return;
  const timeline = new URLSearchParams(location.search).get("timeline") === "1";
  const css = document.createElement("style");
  css.textContent = styles;
  document.head.append(css);
  const ribbon = document.createElement("div");
  ribbon.id = "walk-ribbon";
  const bar = document.createElement("section");
  bar.id = "walk-progress";
  bar.setAttribute("aria-label", "Walk setup");
  bar.hidden = true;
  bar.innerHTML = controls; // Only fixed markup. Even the names of landmarks are untrusted data.
  intro.before(ribbon);
  ribbon.append(intro, bar);
  const el = (id: string) => bar.querySelector<HTMLElement>("#walk-" + id)!;
  const button = (id: string) => el(id) as HTMLButtonElement;
  const select = el("name") as HTMLSelectElement;
  const details = el("details");
  const phase = button("phase");
  const summary = button("summary");
  const pin = button("mark");
  const plan = button("plan");
  phase.setAttribute("aria-live", "polite");
  let progress: Progress | undefined;
  let picking: { version: string; name: string; point?: Point } | undefined;
  let busy = false, error = "", offline = false;
  let lastPreview: Preview | undefined;
  const expand = (show: boolean) => {
    details.hidden = !show;
    phase.setAttribute("aria-expanded", String(show));
    summary.setAttribute("aria-expanded", String(show));
  };
  const list = (id: string, lines: string[]) => el(id).replaceChildren(...lines.filter(Boolean).map(line => {
    const item = document.createElement("li");
    item.textContent = line;
    return item;
  }));

  function draw() {
    options.markPoint(picking?.point ?? null);
    const p = progress;
    const b = p?.brief;
    const preview = lastPreview = options.preview();
    bar.hidden = !b && !p?.invalidBrief && !(timeline && (!intro!.hidden || offline || p?.calibrated === false));
    if (bar.hidden) {
      stage!.classList.remove("walk-picking");
      expand(false);
      return;
    }
    const route = p?.route;
    const state = route?.state ?? "idle";
    const loading = busy || state === "planning" || state === "validating";
    const title = b?.brief || "Walk setup";
    const next = error || (offline ? "Disconnected. Reconnecting to local Review…" : "");
    const standing = picking && [b?.start, b?.end].includes(picking.name);
    const help = picking?.point ? "“" + picking.name + "” · " + picking.point.world.map(x => x.toFixed(2)).join(", ") + " m"
      : picking ? "Click " + (standing ? "the floor at " : "") + "“" + picking.name + "”" : "";
    const activity = (state === "planning" || state === "validating") && route?.message;
    const line = next || help || [p ? progressLine(p, preview) : "Checking project", activity].filter(Boolean).join(" · ");
    const ready = state === "ready" || state === "edited";
    bar.dataset.compact = String(ready && p?.canPlan && !next && !picking);
    summary.querySelector("span")!.textContent = title;
    summary.title = title;
    if (phase.textContent !== line) phase.textContent = line;
    phase.title = next || help || p?.issue || route?.message || line;
    const warning = !!next || !!picking || state === "blocked" || state === "stale" || !!p?.missing.length;
    phase.dataset.tone = phaseTone(preview, warning, bar.dataset.compact === "true");
    stage!.classList.toggle("walk-picking", !!picking && !picking.point && !busy);
    const markable = p?.calibrated && p.inspectionComplete && preview === "ready" && !loading && !picking && !offline;
    pin.hidden = !markable || !p?.missing.length;
    el("cancel").hidden = !picking;
    el("confirm").hidden = !picking?.point;
    button("confirm").disabled = busy || offline || preview !== "ready";
    plan.hidden = !p?.canPlan || !!picking || !["idle", "blocked", "stale"].includes(state);
    plan.textContent = state === "idle" ? "Plan walk" : "Retry walk";
    plan.disabled = loading || offline;
    el("brief").textContent = [title, b?.duration && b.duration + " s", b?.shape].filter(Boolean).join(" · ");
    el("warning").textContent = [next, p?.issue, p?.found ? "People found in " + p.found + " views. Resolve permissions before sharing." : ""].filter(Boolean).join(" ");
    const labels = [["Start", b?.start], ["End", b?.end], ["First gaze", b?.subject], ["Final gaze", b?.reveal]];
    const names = [...new Set(labels.flatMap(([, n]) => n ? [n] : []))];
    if (JSON.stringify(Array.from(select.options, o => o.value)) !== JSON.stringify(names)) {
      select.replaceChildren(...names.map(n => new Option(n, n)));
    }
    el("anchors").hidden = !markable || !names.length;
    list("stages", p ? [
      (p.linked ? "Scan linked" : "Missing scan") + " · preview " + preview,
      (p.calibrated ? "Calibration set · scale " + p.scale : "Calibration unconfirmed") +
        " · " + (p.views ? p.reviewed + "/" + p.views + " views inspected" : "views pending"),
      ...labels.flatMap(([role, name]) => {
        if (!name) return [];
        const point = b?.anchors && Object.hasOwn(b.anchors, name) && b.anchors[name];
        return [role + " · " + name + (point && p.calibrated && !p.staleAnchors ? " · " + point.map(x => x.toFixed(2)).join(", ") + " m" : " · unconfirmed")];
      }),
    ] : []);
    el("result").textContent = route?.message || (p?.canPlan ? "Ready to measure a first draft." : "Waiting for survey and landmarks.");
    list("metrics", route?.details ?? []);
    el("apply").hidden = !p?.canPlan || state !== "proposal" || !route?.id || !!picking;
    button("apply").disabled = busy || offline;
    el("replan").hidden = !ready || !p?.canPlan || !!picking;
    button("replan").disabled = busy || offline;
  }

  let timer = 0, serial = 0;
  async function refresh() {
    window.clearTimeout(timer);
    const id = ++serial;
    try {
      const latest: Progress = await request("progress");
      if (id !== serial) return;
      if (picking && !busy && latest.version !== picking.version) {
        picking = undefined;
        error = "Survey or brief changed. Mark the place again.";
      } else if (progress?.version !== latest.version) error = "";
      if (progress?.route?.id && latest.route?.id && progress.route.id !== latest.route.id) expand(false);
      progress = latest;
      offline = false;
    } catch { if (id === serial) offline = true; }
    if (id !== serial) return;
    draw();
    const active = ["planning", "validating"].includes(progress?.route?.state ?? "");
    timer = window.setTimeout(refresh, active ? 300 : bar.hidden || bar.dataset.compact === "true" ? 3000 : 850);
  }
  async function send(path: string, body: unknown) {
    if (busy || offline) return;
    busy = true;
    error = "";
    draw();
    try {
      await request(path, body);
      picking = undefined;
      expand(false);
    } catch (e) {
      error = (e as Error).message;
      expand(true);
    } finally {
      busy = false;
      await refresh();
    }
  }
  function mark(name?: string) {
    if (!progress || !name || busy) return;
    error = "";
    picking = { version: progress.version, name };
    expand(false);
    draw();
  }
  stage.addEventListener("click", async e => {
    if (!picking || picking.point || busy) return;
    e.stopImmediatePropagation();
    const current = picking;
    busy = true;
    error = "";
    draw();
    try {
      const hit = await options.pick(e.clientX, e.clientY);
      if (!hit) throw Error("No surface here. Click a visible point in the scan.");
      if (picking === current) picking.point = hit;
    } catch (e) { error = (e as Error).message; }
    finally { busy = false; draw(); }
  }, true);
  pin.onclick = () => mark(progress?.missing[0]);
  button("replace").onclick = () => mark(select.value);
  button("confirm").onclick = () => {
    if (picking?.point) void send("anchor", { version: picking.version, name: picking.name, world: picking.point.world });
  };
  button("cancel").onclick = () => { picking = undefined; error = ""; draw(); };
  button("apply").onclick = () => void send("walk", { action: "apply", id: progress?.route?.id });
  button("replan").onclick = () => void send("walk", { action: "replan", version: progress?.version });
  plan.onclick = () => void send("walk", { action: "plan", version: progress?.version });
  phase.onclick = summary.onclick = () => expand(details.hidden);
  button("close").onclick = () => { expand(false); summary.focus(); };
  document.addEventListener("pointerdown", e => {
    if (!details.hidden && e.target instanceof Node && !bar.contains(e.target)) expand(false);
  });
  document.addEventListener("keydown", e => {
    if (e.key !== "Escape" || (details.hidden && !picking)) return;
    e.stopPropagation();
    if (!details.hidden) expand(false);
    else button("cancel").click();
  });
  expand(false);
  const badge = document.getElementById("exact-badge");
  if (badge) new MutationObserver(() => {
    if (progress && options.preview() !== lastPreview) draw();
  }).observe(badge, { attributes: true, attributeFilter: ["data-status"] });
  void refresh();
}
