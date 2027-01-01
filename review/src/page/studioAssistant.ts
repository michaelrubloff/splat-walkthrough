import type { propose } from "../studioAssistant.mts";
import type { StudioApi } from "./studioApi.ts";

type Proposal = Awaited<ReturnType<typeof propose>>;
type Choice = Proposal["choices"][number];

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = "") {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}

export function bindAssistant(host: HTMLElement, api: StudioApi) {
  const block = element("div");
  block.className = "studio-assistant";
  block.innerHTML = [
    "<style>",
    ".studio-assistant {display:grid;gap:9px;line-height:1.45;overflow-wrap:anywhere}",
    ".studio-assistant textarea {box-sizing:border-box;width:100%;resize:vertical;padding:8px;font:inherit;color:inherit;background:#101821;border:1px solid #49617d;border-radius:5px}",
    ".studio-assistant .answers {display:grid;gap:9px}",
    ".studio-assistant .choices {display:flex;gap:5px;flex-wrap:wrap}",
    ".studio-assistant .studio-choice {border-top:1px solid #42546a;padding:9px 0 0;display:grid;gap:6px}",
    ".studio-assistant .studio-choice label {display:flex;align-items:center;justify-content:space-between;gap:7px}",
    ".studio-assistant .studio-choice input {width:84px;max-width:44%;box-sizing:border-box}",
    ".studio-assistant .studio-choice select {max-width:60%}",
    ".studio-assistant p {margin:0}",
    ".studio-assistant small {font-size:12px;color:#b9c5d6}",
    ".studio-assistant .review {color:#f2ca87}",
    ".studio-assistant button {white-space:normal}",
    "</style>",
    '<label for="studio-direction"><strong>Direct a cut</strong> · Offline rules</label>',
    '<small id="studio-anchor"></small>',
    '<textarea id="studio-direction" rows="3" maxlength="4000" placeholder="Look at the panel earlier…"></textarea>',
    '<div class="choices"><button class="btn btn-primary primary" type="button" id="studio-propose">Propose</button>',
    '<button class="btn" type="button" id="studio-example">Two endings</button>',
    '<button class="btn" type="button" id="studio-retry" hidden>Retry here</button></div>',
    '<small>Propose uses local rules. Use Send in the timeline bar to reach a connected assistant.</small>',
    '<div role="status"></div><div class="answers"></div>',
  ].join("");
  host.append(block);
  const prompt = block.querySelector("textarea")!;
  const proposeButton = block.querySelector<HTMLButtonElement>("#studio-propose")!;
  const example = block.querySelector<HTMLButtonElement>("#studio-example")!;
  const retry = block.querySelector<HTMLButtonElement>("#studio-retry")!;
  const anchor = block.querySelector<HTMLElement>("#studio-anchor")!;
  const answers = block.querySelector<HTMLElement>(".answers")!;
  const notice = block.querySelector<HTMLElement>("[role=status]")!;
  const say = (text: string, warning = false) => {
    notice.textContent = text;
    notice.classList.toggle("review", warning);
  };
  let shown: Proposal | undefined, busy = false, storage: string | undefined;
  let last: { step: number; name: string } | undefined;
  const persist = () => {
    if (!storage) return;
    try {
      if (prompt.value) sessionStorage.setItem(storage, prompt.value);
      else sessionStorage.removeItem(storage);
    } catch { /* Memory-only composition is still usable. */ }
  };
  void fetch("api/v1/hello", { cache: "no-store" }).then(async r => {
    if (!r.ok) return;
    const { projectDir } = await r.json();
    if (!projectDir) return;
    storage = "studio-prompt:" + projectDir;
    if (!prompt.value) prompt.value = sessionStorage.getItem(storage)?.slice(0, 4000) ?? "";
    else persist();
    sync();
  }).catch(() => {});

  const clear = () => {
    answers.replaceChildren();
    shown = undefined;
    retry.hidden = true;
  };
  const choose = (title: string, action: () => Promise<void>, primary = false) => {
    const button = element("button", title);
    button.type = "button";
    button.className = primary ? "btn btn-primary primary" : "btn";
    button.onclick = () => run(action);
    return button;
  };
  function sync() {
    const state = api.state();
    const { loop, point } = api.selection();
    const label = "Frame " + api.frame() + (loop ? " · loop " + loop.join("–") : "") +
      (point ? " · surface pinned" : "") + (state?.lock ? " · locked " + state.lock.lo + "–" + state.lock.hi : "");
    if (anchor.textContent !== label) anchor.textContent = label;
    prompt.disabled = busy;
    example.disabled = busy || !!prompt.value.trim();
    proposeButton.disabled = busy || !prompt.value.trim() || !state?.base;
    retry.disabled = proposeButton.disabled;
    if (!shown) return;
    const stale = shown.base !== state?.base;
    for (const el of Array.from(answers.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>("button,input,select"))) {
      el.disabled = busy || (stale && !el.dataset.discard);
    }
    if (!busy && stale) say("The cut or lock changed. Retry here to review fresh values.", true);
  }
  function run(action: () => Promise<void>) {
    if (busy) return;
    busy = true;
    sync();
    void action().catch(err => {
      say(err instanceof Error ? err.message : String(err), true);
      retry.hidden = false;
    }).finally(() => { busy = false; sync(); });
  }
  const complete = (message: string) => {
    clear();
    prompt.value = "";
    persist();
    say(message);
    api.message(message);
  };
  const apply = async (p: Proposal, choice: Choice) => {
    if (p !== shown || p.base !== (await api.call("state")).base) throw Error("Retry the direction on this cut.");
    say("Checking the route and rebuilding " + choice.name + "…");
    const result = await api.call("camera", { base: p.base, edit: choice.edit, saveAs: choice.name });
    if (!result.id || result.unchanged || !result.step) throw Error("No camera or grade change. Check the values.");
    last = { step: result.step, name: choice.name };
    return result;
  };
  function renderChoice(p: Proposal, choice: Choice) {
    const card = element("section");
    card.className = "studio-choice";
    const range = element("small");
    const measurement = element("small");
    const estimate = () => {
      const { frames, fps } = p.context;
      const delta = Math.round(choice.delta * fps);
      range.textContent = "Estimated f" + choice.from + "–" + (frames + delta - 1) +
        " · " + (delta ? "+" + (delta / fps).toFixed(2) + " s" : "same duration");
    };
    estimate();
    card.append(element("strong", choice.name), range);
    const number = (label: string, value: number, update: (v: number) => void) => {
      const wrap = element("label", label);
      const field = element("input");
      field.type = "number";
      field.step = "any";
      field.value = String(value);
      field.oninput = () => {
        update(field.valueAsNumber);
        range.textContent = "Modified · Measure to check timing";
        measurement.textContent = "";
      };
      wrap.append(field);
      card.append(wrap);
    };
    for (const change of choice.edit) {
      if (change.kind === "look") {
        const select = element("select");
        for (const s of p.context.subjects) select.add(new Option(s.name, s.name));
        select.value = change.target;
        select.onchange = () => {
          change.target = select.value;
          measurement.textContent = "";
        };
        const label = element("label", "Gaze");
        label.append(select);
        card.append(label);
        number("Offset from anchor (s)", change.offset, v => change.offset = v);
        number("Turn (s)", change.duration, v => change.duration = v);
      } else if (change.kind === "grade") {
        number("Warm grade (%)", change.amount * 100, v => change.amount = v / 100);
        number("Fade starts (s)", change.at, v => change.at = v);
        card.append(element("small", "Color only · lights unchanged"));
      } else number("Hold at waypoint " + (change.index + 1) + " (s)", change.dwell, v => change.dwell = v);
    }
    for (const warning of choice.warnings) {
      const note = element("small", warning);
      note.className = "review";
      card.append(note);
    }
    const check = choose("Measure", async () => {
      say("Measuring the proposed camera…");
      const r = await api.call("measure", { base: p.base, edit: choice.edit });
      measurement.textContent = r.frames + " frames · " + ((r.frames - p.context.frames) / p.context.fps).toFixed(2) +
        " s change · " + r.details.join(" · ");
      say("Preview only. The cut is unchanged.");
    });
    const commit = choose("Apply & save", async () => {
      const built = await apply(p, choice);
      complete("Saved " + choice.name + " · " + built.frames + " rebuilt frames. Check focus and motion.");
    }, true);
    commit.classList.add("studio-apply");
    const show = choose("Show start", async () => api.seek(choice.from));
    const buttons = element("div");
    buttons.className = "choices";
    buttons.append(show, check, commit);
    card.append(measurement, buttons);
    answers.append(card);
  }
  function show(p: Proposal) {
    clear();
    shown = p;
    retry.hidden = false;
    const { context: c } = p;
    const details = element("details");
    details.append(element("summary", "f" + c.frame + (c.range ? " · " + c.range.join("–") : "") +
      " · " + c.versions.length + (c.versions.length === 1 ? " saved cut" : " saved cuts") + " · " + (p.base ?? "").slice(0, 8)));
    details.append(element("p", "Subjects · " + (c.subjects.map(s => s.name).join(", ") || "none")),
      element("p", "Active · " + (c.cues.map(s => s.label).join(", ") || "none")),
      element("p", "Saved · " + (c.versions.map(v => v.name).join(", ") || "none")));
    if (c.pin) details.append(element("p", "Surface · " + c.pin.map(n => n.toFixed(2)).join(", ")));
    answers.append(details);
    say(p.question ?? "Review the values before applying.", !!p.question);
    if (p.targets) {
      const buttons = element("div");
      buttons.className = "choices";
      for (const target of p.targets) buttons.append(choose(target, () => request(target)));
      answers.append(buttons);
    }
    if (p.question) return;
    if (p.lock) {
      const button = choose("Protect camera f" + p.lock.lo + "–" + p.lock.hi, async () => {
        await api.call("lock", { base: p.base, ...p.lock });
        complete("Locked the camera samples. Duration unchanged.");
      }, true);
      button.id = "studio-lock-direction";
      answers.append(button);
    } else if (p.undo) {
      const { step, undo } = api.state();
      if (!(last?.step === step || typeof undo === "string" && undo.startsWith("Direct "))) {
        say("A proposed ending must be the latest step. Open Cuts to compare earlier versions.", true);
      } else answers.append(choose("Undo " + (undo ?? last?.name) + " only", async () => {
        await api.call("undo", { base: p.base, step });
        last = undefined;
        complete("Rebuilt the previous cut. Saved versions remain in Cuts.");
      }));
    }
    for (const choice of p.choices) renderChoice(p, choice);
    if (p.choices.length === 2) {
      const both = choose("Save both endings", async () => {
        const versions: { current: boolean; name: string; id: string }[] = api.state().versions;
        const name = versions.some(v => v.name === "Original") ? "Before endings" : "Original";
        const original = versions.find(v => v.current) ?? await api.call("save", { base: p.base, name });
        const first = await apply(p, p.choices[0]);
        const after = await api.call("state");
        if (after.step !== first.step || !after.versions.some((v: { id: string; current: boolean }) => v.id === first.id && v.current)) {
          throw Error("First ending saved. A newer edit interrupted the second.");
        }
        say("Reopening the original for the second ending…");
        await api.call("restore", { base: after.base, id: original.id });
        await apply(p, p.choices[1]);
        complete("Rebuilt and saved both endings. Compare with the original in Cuts.");
      }, true);
      both.id = "studio-both";
      answers.append(both, element("small", "Each ending starts from this cut. The second stays open."));
    }
    const reject = choose("Reject", async () => { clear(); say("Rejected. Edit the words to try again."); });
    const back = choose("Take back", async () => complete("Direction cleared. No request was sent."));
    reject.dataset.discard = back.dataset.discard = "true";
    const actions = element("div");
    actions.className = "choices";
    actions.append(reject, back);
    answers.append(actions);
  }
  async function request(target?: string) {
    const cap = target && shown ? { frame: shown.context.frame, range: shown.context.range, point: shown.context.pin, base: shown.base }
      : { frame: api.frame(), range: api.selection().loop, point: api.selection().point, base: api.state().base };
    clear();
    say("Reading this cut…");
    const p = await api.call("propose", { ...cap, text: prompt.value, target });
    show(p);
  }
  example.onclick = () => {
    prompt.value = "Give me two endings. Start turning earlier and hold on the panel in one. In the other, take a gentler turn and warm the picture.";
    prompt.dispatchEvent(new Event("input"));
    prompt.focus();
  };
  prompt.oninput = () => { clear(); say(""); api.message(""); persist(); sync(); };
  prompt.onkeydown = e => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); proposeButton.click(); }
    if (e.key === "Escape") { clear(); say("Proposal closed."); sync(); }
  };
  proposeButton.onclick = retry.onclick = () => run(() => request());
  return sync;
}
