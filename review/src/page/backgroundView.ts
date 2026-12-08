import type { Background, Vec3 } from "../film-types.ts";
import { cloneBackground, cssOf, hexOf, sameBackground, vecOf } from "./color.ts";

export type LookMode = "draft" | "final";

export type BackgroundUpdateKind = "choose" | "preview" | "commit" | "flip" | "silent";

export const FLAT_ONLY_REASON = "this project's picture code draws flat colors only";
export const NO_BACKGROUND_LINE_REASON =
  "blocking.ts has no BACKGROUND line: this project was made before backgrounds";

export type BackgroundControlInput = {
  ready: boolean;
  supportsSky: boolean;
  supportsBackground: boolean;
  supportKnown: boolean;
  saving: boolean;
  noting: boolean;
};

export type BackgroundControlState = {
  skyEnabled: boolean;
  saveEnabled: boolean;
  noteEnabled: boolean;
  skyTitle: string;
  topTitle: string;
  lowTitle: string;
  saveTitle: string;
  reason: string | null;
};

export const backgroundControlState = (s: BackgroundControlInput): BackgroundControlState => {
  const skyEnabled = s.ready && s.supportsSky;
  const saveEnabled = s.ready && s.supportsBackground && !s.saving;
  const noteEnabled = s.ready && !s.noting;
  return {
    skyEnabled,
    saveEnabled,
    noteEnabled,
    skyTitle: s.supportsSky ? "Sky background (B flips last two)" : FLAT_ONLY_REASON,
    topTitle: s.supportsSky ? "Sky top color" : FLAT_ONLY_REASON,
    lowTitle: s.supportsSky ? "Sky horizon color" : FLAT_ONLY_REASON,
    saveTitle: s.supportsBackground
      ? "Save the current background to src/blocking.ts"
      : s.supportsSky
        ? NO_BACKGROUND_LINE_REASON
        : FLAT_ONLY_REASON,
    reason: s.supportKnown && !s.supportsSky ? FLAT_ONLY_REASON : null,
  };
};

const DEFAULT_SKY: { top: Vec3; low: Vec3 } = {
  top: [0.25, 0.45, 0.9],
  low: [0.8, 0.86, 0.95],
};

export type FlipHistory = {
  current: () => Background | null;
  flipTarget: () => Background | null | undefined;
  reset: (bg: Background | null) => void;
  choose: (bg: Background | null) => void;
  preview: (bg: Background | null) => void;
  commitPreview: (bg: Background | null) => void;
  flip: () => Background | null | undefined;
};

export const createFlipHistory = (initial: Background | null): FlipHistory => {
  let cur = cloneBackground(initial);
  let prev: Background | null = null;
  let hasPrev = false;
  let dragOrigin: Background | null = null;
  let hasDragOrigin = false;

  return {
    current: (): Background | null => cloneBackground(cur),

    flipTarget: (): Background | null | undefined => (hasPrev ? cloneBackground(prev) : undefined),

    reset: (bg: Background | null): void => {
      cur = cloneBackground(bg);
      prev = null;
      hasPrev = false;
      dragOrigin = null;
      hasDragOrigin = false;
    },

    choose: (bg: Background | null): void => {
      hasDragOrigin = false;
      dragOrigin = null;
      const next = cloneBackground(bg);
      if (!sameBackground(cur, next)) {
        prev = cur;
        hasPrev = true;
      }
      cur = next;
    },

    preview: (bg: Background | null): void => {
      if (!hasDragOrigin) {
        dragOrigin = cur;
        hasDragOrigin = true;
      }
      const next = cloneBackground(bg);
      if (!sameBackground(dragOrigin, next)) {
        prev = dragOrigin;
        hasPrev = true;
      }
      cur = next;
    },

    commitPreview: (bg: Background | null): void => {
      const origin = hasDragOrigin ? dragOrigin : cur;
      hasDragOrigin = false;
      dragOrigin = null;
      const next = cloneBackground(bg);
      if (!sameBackground(origin, next)) {
        prev = origin;
        hasPrev = true;
      }
      cur = next;
    },

    flip: (): Background | null | undefined => {
      hasDragOrigin = false;
      dragOrigin = null;
      if (!hasPrev) return undefined;
      const next = prev;
      prev = cur;
      cur = next;
      return cloneBackground(cur);
    },
  };
};

export type BackgroundViewOptions = {
  onBackground: (bg: Background | null, kind: BackgroundUpdateKind) => void;
  onLook: (look: LookMode) => void;
  onUseForFilm: () => void;
  onNoteBackground: () => void;
};

export type BackgroundView = {
  reset: (bg: Background | null) => void;
  setBackground: (bg: Background | null, kind: BackgroundUpdateKind) => void;
  setLook: (look: LookMode) => void;
  setReady: (ready: boolean) => void;
  setSupportsBackground: (supported: boolean, skySupported?: boolean) => void;
  setSaving: (saving: boolean) => void;
  setNoting: (noting: boolean) => void;
  setStatus: (text: string | null, kind?: "ok" | "error") => void;
  flip: () => void;
};

type SwatchDef = {
  id: string;
  label: string;
  css: string;
  value: Background | null;
  hex: number;
};

const SWATCHES: readonly SwatchDef[] = [
  { id: "black", label: "Black background", css: "#000000", value: null, hex: 0x000000 },
  { id: "white", label: "White background", css: "#ffffff", value: { color: [1, 1, 1] }, hex: 0xffffff },
  { id: "gray", label: "Gray background", css: "#808080", value: { color: [0.5, 0.5, 0.5] }, hex: 0x808080 },
  { id: "magenta", label: "Magenta background", css: "#ff00ff", value: { color: [1, 0, 1] }, hex: 0xff00ff },
];

export const createBackgroundView = (host: HTMLElement, o: BackgroundViewOptions): BackgroundView => {
  host.textContent = "";

  const history = createFlipHistory(null);
  let ready = false;
  let supportsSky = false;
  let supportsBackground = false;
  let supportKnown = false;
  let saving = false;
  let noting = false;
  let look: LookMode = "draft";
  let lastSky: { top: Vec3; low: Vec3 } = {
    top: [...DEFAULT_SKY.top],
    low: [...DEFAULT_SKY.low],
  };

  const bgGroup = document.createElement("div");
  bgGroup.className = "bg-group";
  bgGroup.setAttribute("role", "group");
  bgGroup.setAttribute("aria-label", "Background");

  const bgLabel = document.createElement("span");
  bgLabel.className = "meta";
  bgLabel.textContent = "Background";

  const swatchRow = document.createElement("div");
  swatchRow.className = "bg-swatches";

  const swatchButtons: { def: SwatchDef; el: HTMLButtonElement }[] = [];
  for (const def of SWATCHES) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "bg-swatch";
    btn.dataset.bg = def.id;
    btn.style.backgroundColor = def.css;
    btn.setAttribute("aria-label", def.label);
    btn.setAttribute("aria-pressed", "false");
    btn.title = `${def.label} (B flips last two)`;
    btn.disabled = true;
    btn.addEventListener("click", () => {
      if (!ready) return;
      o.onBackground(cloneBackground(def.value), "choose");
    });
    swatchRow.appendChild(btn);
    swatchButtons.push({ def, el: btn });
  }

  const colorInput = document.createElement("input");
  colorInput.type = "color";
  colorInput.className = "bg-color-input";
  colorInput.value = "#000000";
  colorInput.setAttribute("aria-label", "Custom background color");
  colorInput.title = "Custom background color";
  colorInput.disabled = true;

  colorInput.addEventListener("input", () => {
    if (!ready) return;
    o.onBackground({ color: vecOf(colorInput.value) }, "preview");
  });

  colorInput.addEventListener("change", () => {
    colorInput.blur();
    if (!ready) return;
    o.onBackground({ color: vecOf(colorInput.value) }, "commit");
  });

  const skyWrap = document.createElement("div");
  skyWrap.className = "bg-sky-group";

  const btnSky = document.createElement("button");
  btnSky.type = "button";
  btnSky.className = "btn btn-small";
  btnSky.dataset.bg = "sky";
  btnSky.textContent = "Sky";
  btnSky.setAttribute("aria-label", "Sky background");
  btnSky.setAttribute("aria-pressed", "false");
  btnSky.title = FLAT_ONLY_REASON;
  btnSky.disabled = true;
  btnSky.addEventListener("click", () => {
    if (!ready || !supportsSky) return;
    o.onBackground(
      { sky: { top: [...lastSky.top], low: [...lastSky.low] } },
      "choose",
    );
  });

  const makeSkyInput = (labelText: string, ariaLabel: string, which: "top" | "low") => {
    const field = document.createElement("label");
    field.className = "bg-sky-field";
    const span = document.createElement("span");
    span.className = "bg-sky-label";
    span.textContent = labelText;
    const input = document.createElement("input");
    input.type = "color";
    input.className = "bg-color-input";
    input.dataset.sky = which;
    input.value = cssOf(lastSky[which]);
    input.setAttribute("aria-label", ariaLabel);
    input.title = FLAT_ONLY_REASON;
    input.disabled = true;

    input.addEventListener("input", () => {
      if (!ready || !supportsSky) return;
      lastSky = {
        top: which === "top" ? vecOf(input.value) : [...lastSky.top],
        low: which === "low" ? vecOf(input.value) : [...lastSky.low],
      };
      o.onBackground({ sky: { top: [...lastSky.top], low: [...lastSky.low] } }, "preview");
    });

    input.addEventListener("change", () => {
      input.blur();
      if (!ready || !supportsSky) return;
      lastSky = {
        top: which === "top" ? vecOf(input.value) : [...lastSky.top],
        low: which === "low" ? vecOf(input.value) : [...lastSky.low],
      };
      o.onBackground({ sky: { top: [...lastSky.top], low: [...lastSky.low] } }, "commit");
    });

    field.append(span, input);
    return { field, input };
  };

  const skyTop = makeSkyInput("Top", "Sky top color", "top");
  const skyLow = makeSkyInput("Horizon", "Sky horizon color", "low");
  skyWrap.append(btnSky, skyTop.field, skyLow.field);

  const actionsWrap = document.createElement("div");
  actionsWrap.className = "bg-actions";

  const btnUse = document.createElement("button");
  btnUse.type = "button";
  btnUse.id = "btn-bg-save";
  btnUse.className = "btn btn-small";
  btnUse.textContent = "Use for this film";
  btnUse.title = FLAT_ONLY_REASON;
  btnUse.disabled = true;
  btnUse.addEventListener("click", () => {
    if (!ready || !supportsBackground || saving) return;
    o.onUseForFilm();
  });

  const btnNote = document.createElement("button");
  btnNote.type = "button";
  btnNote.id = "btn-bg-note";
  btnNote.className = "btn btn-small";
  btnNote.textContent = "Note it";
  btnNote.title = "Pin a note with the current background at this frame";
  btnNote.disabled = true;
  btnNote.addEventListener("click", () => {
    if (!ready || noting) return;
    o.onNoteBackground();
  });

  actionsWrap.append(btnUse, btnNote);

  const elReason = document.createElement("span");
  elReason.id = "bg-reason";
  elReason.className = "bg-reason";
  elReason.hidden = true;

  const elStatus = document.createElement("span");
  elStatus.id = "bg-status";
  elStatus.className = "bg-status";
  elStatus.setAttribute("role", "status");
  elStatus.hidden = true;

  bgGroup.append(bgLabel, swatchRow, colorInput, skyWrap, actionsWrap, elReason, elStatus);

  const lookGroup = document.createElement("div");
  lookGroup.className = "look-group";
  lookGroup.setAttribute("role", "group");
  lookGroup.setAttribute("aria-label", "Look");

  const lookLabel = document.createElement("span");
  lookLabel.className = "meta";
  lookLabel.textContent = "Look";

  const lookSwitch = document.createElement("div");
  lookSwitch.className = "look-switch";

  const btnDraft = document.createElement("button");
  btnDraft.type = "button";
  btnDraft.className = "btn btn-small";
  btnDraft.textContent = "Draft";
  btnDraft.title = "Draft look (no exposure, sharpening, or grain)";
  btnDraft.disabled = true;
  btnDraft.addEventListener("click", () => {
    if (!ready) return;
    o.onLook("draft");
  });

  const btnFinal = document.createElement("button");
  btnFinal.type = "button";
  btnFinal.className = "btn btn-small";
  btnFinal.textContent = "Final";
  btnFinal.title = "Final look (with exposure, sharpening, and grain)";
  btnFinal.disabled = true;
  btnFinal.addEventListener("click", () => {
    if (!ready) return;
    o.onLook("final");
  });

  lookSwitch.append(btnDraft, btnFinal);
  lookGroup.append(lookLabel, lookSwitch);

  host.append(bgGroup, lookGroup);

  const renderBg = (): void => {
    const bg = history.current();
    const isSky = bg !== null && "sky" in bg;
    const flatHex = bg === null ? 0x000000 : "color" in bg ? hexOf(bg.color) : null;

    for (const { def, el } of swatchButtons) {
      const active = flatHex !== null && def.hex === flatHex;
      el.setAttribute("aria-pressed", String(active));
    }
    btnSky.setAttribute("aria-pressed", String(isSky));
    btnSky.classList.toggle("btn-active", isSky);

    if (bg === null) {
      colorInput.value = "#000000";
    } else if ("color" in bg) {
      colorInput.value = cssOf(bg.color);
    } else {
      lastSky = {
        top: [...bg.sky.top],
        low: [...bg.sky.low],
      };
      skyTop.input.value = cssOf(lastSky.top);
      skyLow.input.value = cssOf(lastSky.low);
    }
  };

  const renderLook = (): void => {
    const isDraft = look === "draft";
    btnDraft.setAttribute("aria-pressed", String(isDraft));
    btnDraft.classList.toggle("btn-active", isDraft);
    btnFinal.setAttribute("aria-pressed", String(!isDraft));
    btnFinal.classList.toggle("btn-active", !isDraft);
  };

  const renderDisabled = (): void => {
    for (const { el } of swatchButtons) {
      el.disabled = !ready;
    }
    colorInput.disabled = !ready;

    const ctl = backgroundControlState({
      ready,
      supportsSky,
      supportsBackground,
      supportKnown,
      saving,
      noting,
    });
    btnSky.disabled = !ctl.skyEnabled;
    skyTop.input.disabled = !ctl.skyEnabled;
    skyLow.input.disabled = !ctl.skyEnabled;
    btnUse.disabled = !ctl.saveEnabled;
    btnNote.disabled = !ctl.noteEnabled;

    btnSky.title = ctl.skyTitle;
    skyTop.input.title = ctl.topTitle;
    skyLow.input.title = ctl.lowTitle;
    btnUse.title = ctl.saveTitle;

    if (ctl.reason !== null) {
      elReason.textContent = ctl.reason;
      elReason.hidden = false;
    } else {
      elReason.textContent = "";
      elReason.hidden = true;
    }

    btnDraft.disabled = !ready;
    btnFinal.disabled = !ready;
  };

  renderBg();
  renderLook();
  renderDisabled();

  return {
    reset: (bg: Background | null): void => {
      history.reset(bg);
      renderBg();
    },

    setBackground: (bg: Background | null, kind: BackgroundUpdateKind): void => {
      if (kind === "choose") {
        history.choose(bg);
      } else if (kind === "preview") {
        history.preview(bg);
      } else if (kind === "commit") {
        history.commitPreview(bg);
      } else if (kind === "flip") {
        const flipped = history.flip();
        if (flipped === undefined || !sameBackground(flipped, bg)) {
          history.choose(bg);
        }
      } else {
        history.reset(bg);
      }
      renderBg();
    },

    setLook: (nextLook: LookMode): void => {
      look = nextLook;
      renderLook();
    },

    setReady: (nextReady: boolean): void => {
      ready = nextReady;
      renderDisabled();
    },

    setSupportsBackground: (supported: boolean, skySupported = supported): void => {
      supportsBackground = supported;
      supportsSky = skySupported || supported;
      supportKnown = true;
      renderDisabled();
    },

    setSaving: (nextSaving: boolean): void => {
      saving = nextSaving;
      renderDisabled();
    },

    setNoting: (nextNoting: boolean): void => {
      noting = nextNoting;
      renderDisabled();
    },

    setStatus: (text: string | null, kind: "ok" | "error" = "ok"): void => {
      if (!text) {
        elStatus.textContent = "";
        elStatus.hidden = true;
        delete elStatus.dataset.kind;
        return;
      }
      elStatus.textContent = text;
      elStatus.dataset.kind = kind;
      elStatus.hidden = false;
    },

    flip: (): void => {
      if (!ready) return;
      const target = history.flipTarget();
      if (target === undefined) return;
      o.onBackground(target, "flip");
    },
  };
};
