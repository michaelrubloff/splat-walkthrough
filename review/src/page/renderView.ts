import type { FilmDoc } from "../film-types.ts";
import {
  formatDuration,
  formatMiB,
  formatReadableTimeRange,
  staleWarningLines,
  UNKNOWN_ENGINE_REASON,
} from "../renderFormat.ts";
import type {
  MachineFacts,
  MemoryEstimate,
  RenderChoiceId,
  RenderChoicePlan,
  RenderPanelState,
  RenderPlan,
  RenderState,
} from "../render-types.ts";

export type RenderViewOptions = {
  button: HTMLButtonElement | null;
  panel: HTMLElement;
  onReleaseScan: () => Promise<void>;
  onReloadScan: () => Promise<void>;
  onStateChange?: () => void;
};

export type RenderViewApi = {
  state: () => RenderPanelState;
  open: () => Promise<void>;
  close: () => Promise<void>;
  start: (choice: RenderChoiceId, force?: boolean) => Promise<void>;
  cancel: () => Promise<void>;
  renderAgain: () => Promise<void>;
  backToReview: () => Promise<void>;
  reveal: () => Promise<void>;
};

export type RenderView = {
  setFilm: (film: FilmDoc) => void;
  setShapePreview: (active: boolean) => void;
  setReady: (ready: boolean) => void;
  syncOnLoad: () => Promise<boolean>;
  syncFromServer: () => Promise<void>;
  applyServerState: (next: RenderState) => void;
  isOpen: () => boolean;
  handleEscape: () => boolean;
  state: () => RenderPanelState;
  api: RenderViewApi;
};

const readApiError = async (res: Response, fallback: string): Promise<string> => {
  try {
    const data = (await res.json()) as { error?: unknown };
    if (typeof data.error === "string" && data.error) return data.error;
  } catch {
    // ignore non-JSON body
  }
  return `${fallback} (HTTP ${res.status})`;
};

const fetchRenderPlan = async (): Promise<RenderPlan> => {
  const res = await fetch("api/render/plan", { cache: "no-store" });
  if (!res.ok) throw new Error(await readApiError(res, "Could not load render plan"));
  return (await res.json()) as RenderPlan;
};

const fetchRenderState = async (): Promise<RenderState> => {
  const res = await fetch("api/render", { cache: "no-store" });
  if (!res.ok) throw new Error(await readApiError(res, "Could not load render status"));
  return (await res.json()) as RenderState;
};

/** The server's 409 when drafts are open and the render was not confirmed: how many would be left out. */
class DraftsWouldBeLeftOut extends Error {
  drafts: number;
  constructor(drafts: number) {
    super(draftsQuestion(drafts));
    this.drafts = drafts;
  }
}

const draftsQuestion = (n: number): string =>
  `${n} ${n === 1 ? "draft" : "drafts"} won't be in this render. Render anyway?`;

/** How many drafts are open, or 0 when that can't be read (the server asks again when it starts the render). */
const fetchOpenDraftCount = async (): Promise<number> => {
  try {
    const res = await fetch("api/v1/requests", { cache: "no-store" });
    if (!res.ok) return 0;
    const data = (await res.json()) as { requests?: { kind?: unknown }[] };
    return (data.requests ?? []).filter((r) => r.kind === "draft").length;
  } catch {
    return 0;
  }
};

const postStartRender = async (choice: RenderChoiceId, force: boolean, confirmDrafts: boolean): Promise<RenderState> => {
  const res = await fetch("api/render", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ choice, ...(force ? { force: true } : {}), ...(confirmDrafts ? { confirmDrafts: true } : {}) }),
  });
  if (res.status === 409) {
    const data = (await res.clone().json().catch(() => null)) as { drafts?: unknown } | null;
    if (data && typeof data.drafts === "number") throw new DraftsWouldBeLeftOut(data.drafts);
  }
  if (!res.ok) throw new Error(await readApiError(res, "Could not start render"));
  return (await res.json()) as RenderState;
};

const deleteCancelRender = async (): Promise<RenderState> => {
  const res = await fetch("api/render", { method: "DELETE" });
  if (!res.ok) throw new Error(await readApiError(res, "Could not cancel render"));
  return (await res.json()) as RenderState;
};

const postDismissRender = async (): Promise<{ ok: true; state: RenderState } | { ok: false; status: number; error: string }> => {
  const res = await fetch("api/render/dismiss", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      error: await readApiError(res, "Could not reset render panel"),
    };
  }
  return { ok: true, state: (await res.json()) as RenderState };
};

const postRevealRender = async (): Promise<void> => {
  const res = await fetch("api/render/reveal", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  if (!res.ok) throw new Error(await readApiError(res, "Could not open folder"));
};

const formatGpuMemoryNeed = (mem: MemoryEstimate): string => {
  if (mem.gpuMiB === null) return "unknown";
  const tag = mem.gpuSource === "measured" ? "measured" : "estimated";
  return `about ${formatMiB(mem.gpuMiB)} (${tag})`;
};

const formatMachineSummary = (m: MachineFacts): string => {
  const parts: string[] = [];
  if (m.gpu.name) {
    const gpuLabel =
      m.gpu.gpuCount !== null && m.gpu.gpuCount > 1 && m.gpu.index !== null
        ? `GPU ${m.gpu.index + 1} of ${m.gpu.gpuCount}`
        : "GPU";
    if (m.gpu.memoryTotalMiB !== null && m.gpu.memoryFreeMiB !== null) {
      const kind = m.gpu.unified ? "unified free" : "free";
      parts.push(
        `${gpuLabel}: ${m.gpu.name} (${formatMiB(m.gpu.memoryFreeMiB)} ${kind} of ${formatMiB(m.gpu.memoryTotalMiB)})`,
      );
    } else if (m.gpu.memoryTotalMiB !== null) {
      parts.push(`${gpuLabel}: ${m.gpu.name} (${formatMiB(m.gpu.memoryTotalMiB)})`);
    } else {
      parts.push(`${gpuLabel}: ${m.gpu.name}`);
    }
  } else {
    parts.push("GPU: unknown");
  }

  if (m.systemMemoryTotalMiB !== null && m.systemMemoryFreeMiB !== null) {
    parts.push(
      `System memory: ${formatMiB(m.systemMemoryFreeMiB)} free of ${formatMiB(m.systemMemoryTotalMiB)}`,
    );
  } else if (m.systemMemoryTotalMiB !== null) {
    parts.push(`System memory: ${formatMiB(m.systemMemoryTotalMiB)} total (free unknown)`);
  } else {
    parts.push("System memory: unknown");
  }

  if (m.cpuCores !== null) {
    parts.push(`CPU: ${m.cpuCores} cores`);
  }

  if (m.diskFreeMiB !== null) {
    parts.push(`Disk: ${formatMiB(m.diskFreeMiB)} free`);
  } else {
    parts.push("Disk: unknown");
  }
  return parts.join(" | ");
};

const verdictBadgeLabel = (kind: RenderChoicePlan["verdict"]["kind"]): string => {
  if (kind === "ready") return "Ready";
  if (kind === "tight") return "Tight";
  if (kind === "not_enough") return "Not enough";
  return "Could not check";
};

export const createRenderView = (o: RenderViewOptions): RenderView => {
  let film: FilmDoc | null = null;
  let previewingShape = false;
  let ready = false;
  let open = false;
  let loading = false;
  let releasing = false;
  let reloadingScan = false;
  let scanReleased = false;
  let plan: RenderPlan | null = null;
  let renderState: RenderState = { status: "idle" };
  let armedForceChoice: RenderChoiceId | null = null;
  let askDrafts: { choice: RenderChoiceId; force: boolean; drafts: number } | null = null;
  let errorText: string | null = null;
  let statusNote: string | null = null;
  let tickTimer: number | null = null;

  const stopTick = (): void => {
    if (tickTimer !== null) {
      window.clearInterval(tickTimer);
      tickTimer = null;
    }
  };

  const ensureTick = (): void => {
    if (renderState.status === "running" && open) {
      if (tickTimer === null) {
        tickTimer = window.setInterval(() => {
          if (renderState.status !== "running" || !open) {
            stopTick();
            return;
          }
          renderPanel();
        }, 1000);
      }
    } else {
      stopTick();
    }
  };

  const getStateSnapshot = (): RenderPanelState => ({
    open,
    loading: loading || releasing || reloadingScan,
    scanReleased,
    plan,
    render:
      renderState.status === "failed"
        ? { ...renderState, lastLines: [...renderState.lastLines] }
        : { ...renderState },
    armedForceChoice,
    error: errorText,
  });

  const updateButton = (): void => {
    const btn = o.button;
    if (!btn) return;
    if (!film) {
      btn.disabled = true;
      btn.title = "Wait for the film to load";
      btn.textContent = "Render";
      return;
    }
    if (film.project.engine === "unknown") {
      btn.disabled = true;
      btn.title = UNKNOWN_ENGINE_REASON;
      btn.textContent = "Render";
      return;
    }
    btn.disabled = !ready && !scanReleased && renderState.status !== "running";
    btn.title = "Open render options";
    btn.textContent = renderState.status === "running" ? "Rendering..." : "Render";
    btn.classList.toggle("btn-active", open || renderState.status === "running");
  };

  const notify = (): void => {
    updateButton();
    ensureTick();
    renderPanel();
    o.onStateChange?.();
  };

  const liveElapsedSeconds = (): number => {
    if (renderState.status !== "running") return 0;
    const started = Date.parse(renderState.startedAt);
    if (!Number.isFinite(started)) return renderState.elapsedSeconds;
    return Math.max(renderState.elapsedSeconds, Math.round((Date.now() - started) / 1000));
  };

  const liveEtaSeconds = (elapsed: number): number | null => {
    if (renderState.status !== "running") return null;
    if (renderState.frame <= 0 || renderState.totalFrames <= 0 || elapsed <= 0) {
      return renderState.etaSeconds;
    }
    const remaining = Math.max(0, renderState.totalFrames - renderState.frame);
    return Math.round((elapsed / renderState.frame) * remaining);
  };

  const renderAgain = async (): Promise<void> => {
    if (renderState.status === "running" || loading || releasing || reloadingScan) return;
    loading = true;
    armedForceChoice = null;
    askDrafts = null;
    errorText = null;
    statusNote = null;
    notify();
    try {
      if (
        renderState.status === "done" ||
        renderState.status === "failed" ||
        (renderState.status === "idle" && renderState.warning)
      ) {
        const res = await postDismissRender();
        if (!res.ok) {
          if (res.status === 409) {
            await syncFromServer();
            return;
          }
          throw new Error(res.error);
        }
        renderState = res.state;
      }
      plan = await fetchRenderPlan();
    } catch (err) {
      errorText = err instanceof Error ? err.message : String(err);
    } finally {
      loading = false;
      notify();
    }
  };

  const backToReview = async (): Promise<void> => {
    if (renderState.status === "running" || reloadingScan) return;
    if (
      renderState.status === "done" ||
      renderState.status === "failed" ||
      (renderState.status === "idle" && renderState.warning)
    ) {
      try {
        const res = await postDismissRender();
        if (!res.ok) {
          if (res.status === 409) {
            // Another tab started a render: sync state and do not reload the scan onto the GPU.
            await syncFromServer();
            return;
          }
          renderState = { status: "idle" };
        } else {
          renderState = res.state;
        }
      } catch {
        // Still allow returning to review on a transient network error.
        renderState = { status: "idle" };
      }
    }
    open = false;
    armedForceChoice = null;
    askDrafts = null;
    errorText = null;
    statusNote = null;
    if (scanReleased) {
      reloadingScan = true;
      notify();
      try {
        await o.onReloadScan();
        scanReleased = false;
      } catch (err) {
        errorText = err instanceof Error ? err.message : String(err);
      } finally {
        reloadingScan = false;
      }
    }
    notify();
  };

  const closePanel = async (): Promise<void> => {
    if (renderState.status === "running") return;
    await backToReview();
  };

  const openPanel = async (): Promise<void> => {
    if (film && film.project.engine === "unknown") return;
    open = true;
    loading = true;
    armedForceChoice = null;
    askDrafts = null;
    errorText = null;
    statusNote = null;
    notify();
    try {
      const [nextState, nextPlan] = await Promise.all([
        fetchRenderState(),
        fetchRenderPlan(),
      ]);
      renderState = nextState;
      plan = nextPlan;
    } catch (err) {
      errorText = err instanceof Error ? err.message : String(err);
    } finally {
      loading = false;
      notify();
    }
  };

  const startChoice = async (choiceId: RenderChoiceId, force = false, confirmDrafts = false): Promise<void> => {
    if (releasing || renderState.status === "running") return;
    errorText = null;
    statusNote = null;
    armedForceChoice = null;
    askDrafts = null;
    if (!confirmDrafts && !scanReleased) {
      // a render never includes drafts: ask before the scan is let go, so the user can still say no
      const drafts = await fetchOpenDraftCount();
      if (drafts > 0) {
        askDrafts = { choice: choiceId, force, drafts };
        notify();
        return;
      }
    }
    releasing = true;
    notify();

    let didRelease = false;
    try {
      if (!scanReleased) {
        await o.onReleaseScan();
        scanReleased = true;
        didRelease = true;
      }
      const next = await postStartRender(choiceId, force, confirmDrafts);
      renderState = next;
    } catch (err) {
      if (err instanceof DraftsWouldBeLeftOut) askDrafts = { choice: choiceId, force, drafts: err.drafts };
      else errorText = err instanceof Error ? err.message : String(err);
      if (didRelease) {
        try {
          await o.onReloadScan();
          scanReleased = false;
        } catch {
          // keep scanReleased = true so Back to review can retry
        }
      }
    } finally {
      releasing = false;
      notify();
    }
  };

  const cancelActive = async (): Promise<void> => {
    if (renderState.status !== "running" || renderState.canceling) return;
    errorText = null;
    renderState = { ...renderState, canceling: true };
    notify();
    try {
      const next = await deleteCancelRender();
      renderState = next;
      if (next.status === "idle") {
        try {
          plan = await fetchRenderPlan();
        } catch {
          // ignore plan refresh failure
        }
      }
    } catch (err) {
      errorText = err instanceof Error ? err.message : String(err);
    } finally {
      notify();
    }
  };

  const revealFinished = async (): Promise<void> => {
    errorText = null;
    statusNote = null;
    try {
      await postRevealRender();
      statusNote = "Opened the output folder.";
    } catch (err) {
      errorText = err instanceof Error ? err.message : String(err);
    }
    notify();
  };

  const renderChoicesView = (body: HTMLElement): void => {
    if (loading) {
      const msg = document.createElement("p");
      msg.className = "render-message";
      msg.textContent = "Checking this computer and building render estimates...";
      body.appendChild(msg);
      return;
    }
    if (releasing) {
      const msg = document.createElement("p");
      msg.className = "render-message";
      msg.textContent = "Releasing the scan from GPU memory and starting the render...";
      body.appendChild(msg);
      return;
    }
    if (!plan) {
      const msg = document.createElement("p");
      msg.className = "render-message";
      msg.textContent = errorText ?? "Render plan is not available.";
      body.appendChild(msg);
      return;
    }

    const machineBar = document.createElement("div");
    machineBar.className = "render-machine";
    machineBar.textContent = formatMachineSummary(plan.machine);
    body.appendChild(machineBar);

    if (!scanReleased && plan.machine.gpu.memoryFreeMiB !== null) {
      const vramNote = document.createElement("div");
      vramNote.className = "render-vram-note";
      vramNote.textContent = plan.machine.gpu.unified
        ? "Free memory shown here includes this window's loaded scan, which is released before a render starts."
        : "Free GPU memory shown here includes this window's loaded scan, which is released before a render starts.";
      body.appendChild(vramNote);
    }

    const staleLines = staleWarningLines(film ? film.stale : plan.stale);
    if (staleLines.length > 0) {
      const staleBox = document.createElement("div");
      staleBox.className = "render-stale";
      staleBox.setAttribute("role", "alert");
      for (const line of staleLines) {
        const div = document.createElement("div");
        div.className = "render-stale-line";
        div.textContent = line;
        staleBox.appendChild(div);
      }
      body.appendChild(staleBox);
    }

    if (plan.disabledReason) {
      const reason = document.createElement("p");
      reason.className = "render-error";
      reason.textContent = plan.disabledReason;
      body.appendChild(reason);
    }

    const grid = document.createElement("div");
    grid.className = "render-choices";

    for (const choice of plan.choices) {
      const card = document.createElement("div");
      card.className = "render-card";
      card.dataset.choice = choice.id;

      const title = document.createElement("h3");
      title.className = "render-card-title";
      title.textContent = choice.label;

      const desc = document.createElement("div");
      desc.className = "render-card-desc";
      desc.textContent = choice.description;

      const dl = document.createElement("dl");
      dl.className = "render-specs";
      const addRow = (k: string, v: string, sub?: string): void => {
        const dt = document.createElement("dt");
        dt.textContent = k;
        const dd = document.createElement("dd");
        dd.textContent = v;
        if (sub) {
          const small = document.createElement("div");
          small.className = "render-spec-note";
          small.textContent = sub;
          dd.appendChild(small);
        }
        dl.append(dt, dd);
      };

      addRow("Frame size", `${choice.width} x ${choice.height}`);
      addRow("Frames", `${choice.frames.toLocaleString("en-US")} frames`);
      addRow("Output file", choice.outputFile);
      addRow("Expected time", formatReadableTimeRange(choice.time), choice.time.note);
      addRow("GPU memory", formatGpuMemoryNeed(choice.memory));
      addRow(
        "System memory",
        choice.memory.systemMiB !== null ? `about ${formatMiB(choice.memory.systemMiB)}` : "unknown",
      );
      addRow("Disk space", `about ${formatMiB(choice.memory.diskMiB)}`);

      const verdictBox = document.createElement("div");
      verdictBox.className = "render-verdict";
      const unconfirmed = film?.calibrationTodo && choice.verdict.kind === "ready";
      verdictBox.dataset.kind = unconfirmed ? "neutral" : choice.verdict.kind;
      const badge = document.createElement("span");
      badge.className = "render-verdict-badge";
      badge.dataset.kind = verdictBox.dataset.kind;
      badge.textContent = unconfirmed ? "Estimate" : verdictBadgeLabel(choice.verdict.kind);
      const verdictText = document.createElement("span");
      verdictText.className = "render-verdict-text";
      verdictText.textContent = unconfirmed ? choice.verdict.message.replace(/^Ready: needs/, "Needs") : choice.verdict.message;
      verdictBox.append(badge, verdictText);

      const actionWrap = document.createElement("div");
      actionWrap.className = "render-card-actions";
      const btnStart = document.createElement("button");
      btnStart.type = "button";
      btnStart.dataset.startChoice = choice.id;

      const isNotEnough = choice.verdict.kind === "not_enough";
      const isArmed = isNotEnough && armedForceChoice === choice.id;

      if (isNotEnough) {
        btnStart.className = isArmed ? "btn btn-danger" : "btn btn-warn";
        btnStart.textContent = isArmed ? "Click again to render anyway" : "Render anyway";
      } else {
        btnStart.className = "btn btn-primary";
        btnStart.textContent = "Start";
      }
      btnStart.disabled = plan.disabledReason !== null || choice.command === null;

      const drafting = askDrafts !== null && askDrafts.choice === choice.id ? askDrafts : null;
      if (drafting) {
        btnStart.className = "btn btn-warn";
        btnStart.textContent = "Render anyway";
      }

      btnStart.addEventListener("click", () => {
        if (drafting) {
          void startChoice(choice.id, drafting.force, true);
          return;
        }
        if (isNotEnough && !isArmed) {
          armedForceChoice = choice.id;
          notify();
          return;
        }
        void startChoice(choice.id, isNotEnough);
      });

      actionWrap.appendChild(btnStart);

      if (drafting) {
        const draftNote = document.createElement("div");
        draftNote.className = "render-confirm-note";
        draftNote.dataset.draftsNote = String(drafting.drafts);
        draftNote.textContent = draftsQuestion(drafting.drafts);
        actionWrap.appendChild(draftNote);
      } else if (isArmed) {
        const confirmNote = document.createElement("div");
        confirmNote.className = "render-confirm-note";
        confirmNote.textContent =
          "This computer may run out of memory or disk space. Click again to start.";
        actionWrap.appendChild(confirmNote);
      }

      card.append(title, desc, dl, verdictBox, actionWrap);
      grid.appendChild(card);
    }

    body.appendChild(grid);

    if (scanReleased) {
      const foot = document.createElement("div");
      foot.className = "render-footer-actions";
      const btnBack = document.createElement("button");
      btnBack.type = "button";
      btnBack.className = "btn";
      btnBack.textContent = "Back to review";
      btnBack.addEventListener("click", () => {
        void backToReview();
      });
      foot.appendChild(btnBack);
      body.appendChild(foot);
    }
  };

  const renderRunningView = (body: HTMLElement): void => {
    if (renderState.status !== "running") return;
    const heading = document.createElement("h3");
    heading.className = "render-stage-title";
    heading.textContent = `${renderState.label} (${renderState.width} x ${renderState.height})`;

    const fileLine = document.createElement("div");
    fileLine.className = "render-path";
    fileLine.textContent = renderState.outputFile;

    const total = Math.max(1, renderState.totalFrames);
    const pct = Math.min(100, Math.round((renderState.frame / total) * 100));

    const track = document.createElement("div");
    track.className = "render-progress-track";
    track.setAttribute("role", "progressbar");
    track.setAttribute("aria-valuemin", "0");
    track.setAttribute("aria-valuemax", String(renderState.totalFrames));
    track.setAttribute("aria-valuenow", String(renderState.frame));

    const fill = document.createElement("div");
    fill.className =
      renderState.frame === 0
        ? "render-progress-fill render-progress-indeterminate"
        : "render-progress-fill";
    fill.style.width = renderState.frame === 0 ? "25%" : `${pct}%`;
    track.appendChild(fill);

    const elapsed = liveElapsedSeconds();
    const eta = liveEtaSeconds(elapsed);

    const stats = document.createElement("div");
    stats.className = "render-progress-stats";

    const frameStat = document.createElement("span");
    frameStat.textContent =
      renderState.frame > 0
        ? `Frame ${renderState.frame.toLocaleString("en-US")} of ${renderState.totalFrames.toLocaleString("en-US")} (${pct}%)`
        : `Starting render (0 of ${renderState.totalFrames.toLocaleString("en-US")} frames)`;

    const elapsedStat = document.createElement("span");
    elapsedStat.textContent = `Elapsed: ${formatDuration(elapsed)}`;

    const leftStat = document.createElement("span");
    leftStat.textContent =
      eta !== null ? `Time left: about ${formatDuration(eta)}` : "Time left: waiting for first frames";

    stats.append(frameStat, elapsedStat, leftStat);

    const actions = document.createElement("div");
    actions.className = "render-footer-actions";
    const btnCancel = document.createElement("button");
    btnCancel.type = "button";
    btnCancel.id = "btn-render-cancel";
    btnCancel.className = "btn btn-danger";
    btnCancel.textContent = renderState.canceling ? "Canceling..." : "Cancel";
    btnCancel.disabled = renderState.canceling;
    btnCancel.addEventListener("click", () => {
      void cancelActive();
    });
    actions.appendChild(btnCancel);

    body.append(heading, fileLine, track, stats, actions);
  };

  const renderDoneView = (body: HTMLElement): void => {
    if (renderState.status !== "done") return;
    const heading = document.createElement("h3");
    heading.className = "render-stage-title";
    heading.textContent = `${renderState.label} finished`;

    const meta = document.createElement("div");
    meta.className = "render-done-meta";
    meta.textContent = `${renderState.frames.toLocaleString("en-US")} frames at ${renderState.width} x ${renderState.height} in ${formatDuration(renderState.elapsedSeconds)}.`;

    const pathEl = document.createElement("div");
    pathEl.className = "render-path";
    pathEl.textContent = renderState.outputPath;

    const actions = document.createElement("div");
    actions.className = "render-footer-actions";

    const btnReveal = document.createElement("button");
    btnReveal.type = "button";
    btnReveal.id = "btn-render-reveal";
    btnReveal.className = "btn";
    btnReveal.textContent = "Show in folder";
    btnReveal.addEventListener("click", () => {
      void revealFinished();
    });

    const btnAgain = document.createElement("button");
    btnAgain.type = "button";
    btnAgain.id = "btn-render-again";
    btnAgain.className = "btn";
    btnAgain.textContent = "Render again";
    btnAgain.disabled = loading || reloadingScan;
    btnAgain.addEventListener("click", () => {
      void renderAgain();
    });

    const btnBack = document.createElement("button");
    btnBack.type = "button";
    btnBack.id = "btn-render-back";
    btnBack.className = "btn btn-primary";
    btnBack.textContent = reloadingScan ? "Loading scan..." : "Back to review";
    btnBack.disabled = reloadingScan;
    btnBack.addEventListener("click", () => {
      void backToReview();
    });

    actions.append(btnReveal, btnAgain, btnBack);
    body.append(heading, meta, pathEl, actions);

    if (statusNote) {
      const note = document.createElement("div");
      note.className = "render-status-note";
      note.textContent = statusNote;
      body.appendChild(note);
    }
  };

  const renderFailedView = (body: HTMLElement): void => {
    if (renderState.status !== "failed") return;
    const heading = document.createElement("h3");
    heading.className = "render-stage-title render-stage-failed";
    heading.textContent = `${renderState.label} failed`;

    const summary = document.createElement("p");
    summary.className = "render-error";
    summary.textContent = renderState.message;

    const logBox = document.createElement("pre");
    logBox.className = "render-log";
    logBox.textContent = renderState.lastLines.join("\n");

    const actions = document.createElement("div");
    actions.className = "render-footer-actions";

    const btnAgain = document.createElement("button");
    btnAgain.type = "button";
    btnAgain.id = "btn-render-again";
    btnAgain.className = "btn";
    btnAgain.textContent = "Render again";
    btnAgain.disabled = loading || reloadingScan;
    btnAgain.addEventListener("click", () => {
      void renderAgain();
    });

    const btnBack = document.createElement("button");
    btnBack.type = "button";
    btnBack.id = "btn-render-back";
    btnBack.className = "btn btn-primary";
    btnBack.textContent = reloadingScan ? "Loading scan..." : "Back to review";
    btnBack.disabled = reloadingScan;
    btnBack.addEventListener("click", () => {
      void backToReview();
    });

    actions.append(btnAgain, btnBack);
    body.append(heading, summary, logBox, actions);
  };

  const renderPanel = (): void => {
    o.panel.hidden = !open;
    if (!open) {
      o.panel.textContent = "";
      return;
    }

    o.panel.textContent = "";
    const dialog = document.createElement("div");
    dialog.className = "render-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "Render");

    const header = document.createElement("div");
    header.className = "render-header";

    const title = document.createElement("h2");
    title.className = "render-title";
    title.textContent = "Render";

    header.appendChild(title);

    if (renderState.status !== "running" && !releasing && !reloadingScan) {
      const btnClose = document.createElement("button");
      btnClose.type = "button";
      btnClose.id = "btn-render-close";
      btnClose.className = "btn";
      btnClose.textContent = scanReleased ? "Back to review" : "Close";
      btnClose.addEventListener("click", () => {
        void closePanel();
      });
      header.appendChild(btnClose);
    }

    const body = document.createElement("div");
    body.className = "render-body";

    if (previewingShape && film) {
      const notice = document.createElement("p");
      notice.textContent = `Renders use the project's shape, ${film.track.shape ?? "16:9"}.`;
      body.appendChild(notice);
    }

    if (errorText && renderState.status !== "failed") {
      const errBanner = document.createElement("div");
      errBanner.className = "render-error";
      errBanner.setAttribute("role", "alert");
      errBanner.textContent = errorText;
      body.appendChild(errBanner);
    }

    if (film?.calibrationTodo) {
      const warning = document.createElement("div");
      warning.className = "render-stale";
      warning.setAttribute("role", "alert");
      warning.textContent = "This project’s calibration is unconfirmed (src/scene.json still has a TODO), so sizes and speeds in the film may be wrong.";
      body.appendChild(warning);
    }

    if ((renderState.status === "idle" || renderState.status === "running") && renderState.warning) {
      const warnBanner = document.createElement("div");
      warnBanner.className = "render-stale";
      warnBanner.setAttribute("role", "alert");
      warnBanner.textContent = renderState.warning;
      body.appendChild(warnBanner);
    }

    if (renderState.status === "running") {
      renderRunningView(body);
    } else if (renderState.status === "done") {
      renderDoneView(body);
    } else if (renderState.status === "failed") {
      renderFailedView(body);
    } else {
      renderChoicesView(body);
    }

    dialog.append(header, body);
    o.panel.appendChild(dialog);
  };

  const applyServerState = (next: RenderState): void => {
    const prev = renderState;
    renderState = next;
    // Idle with a warning that turns into plain idle (another tab dismissed it) also needs a fresh plan.
    const warningCleared = prev.status === "idle" && Boolean(prev.warning) && !(next.status === "idle" && next.warning);
    if (next.status === "running") {
      open = true;
    } else if ((prev.status !== "idle" || warningCleared) && next.status === "idle" && open) {
      void fetchRenderPlan()
        .then((p) => {
          plan = p;
          notify();
        })
        .catch(() => {
          // ignore
        });
    }
    notify();
  };

  const syncFromServer = async (): Promise<void> => {
    try {
      const st = await fetchRenderState();
      applyServerState(st);
    } catch {
      // ignore transient errors during reconnect
    }
  };

  o.button?.addEventListener("click", () => {
    if (open && renderState.status !== "running") {
      void closePanel();
    } else if (!open) {
      void openPanel();
    }
  });

  updateButton();
  renderPanel();

  const api: RenderViewApi = {
    state: getStateSnapshot,
    open: openPanel,
    close: closePanel,
    start: startChoice,
    cancel: cancelActive,
    renderAgain,
    backToReview,
    reveal: revealFinished,
  };

  return {
    setFilm: (nextFilm: FilmDoc): void => {
      film = nextFilm;
      if (plan) {
        plan = { ...plan, stale: { ...nextFilm.stale } };
      }
      notify();
    },

    setShapePreview: active => {
      if (previewingShape === active) return;
      previewingShape = active;
      renderPanel();
    },

    setReady: (nextReady: boolean): void => {
      ready = nextReady;
      updateButton();
    },

    syncOnLoad: async (): Promise<boolean> => {
      try {
        const st = await fetchRenderState();
        renderState = st;
        if (st.status === "running") {
          scanReleased = true;
          open = true;
          notify();
          return true;
        }
      } catch {
        // ignore if server is starting or unreachable
      }
      return false;
    },

    syncFromServer,

    applyServerState,

    isOpen: (): boolean => open,

    handleEscape: (): boolean => {
      if (!open) return false;
      if (renderState.status !== "running" && !releasing && !reloadingScan) {
        void closePanel();
      }
      return true;
    },

    state: getStateSnapshot,
    api,
  };
};
