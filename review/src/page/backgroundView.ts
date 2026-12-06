import type { Background } from "../film-types.ts";
import { cloneBackground, cssOf, hexOf, sameBackground, vecOf } from "./color.ts";

export type LookMode = "draft" | "final";

export type BackgroundUpdateKind = "choose" | "preview" | "commit" | "flip" | "silent";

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
};

export type BackgroundView = {
  reset: (bg: Background | null) => void;
  setBackground: (bg: Background | null, kind: BackgroundUpdateKind) => void;
  setLook: (look: LookMode) => void;
  setReady: (ready: boolean) => void;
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
  let look: LookMode = "draft";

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
    if (!ready) return;
    o.onBackground({ color: vecOf(colorInput.value) }, "commit");
  });

  const btnSky = document.createElement("button");
  btnSky.type = "button";
  btnSky.className = "btn btn-small";
  btnSky.textContent = "Sky";
  btnSky.setAttribute("aria-label", "Sky background");
  btnSky.setAttribute("aria-pressed", "false");
  btnSky.title = "Sky background (not available yet)";
  btnSky.disabled = true;

  bgGroup.append(bgLabel, swatchRow, colorInput, btnSky);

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

    if (bg === null) {
      colorInput.value = "#000000";
    } else if ("color" in bg) {
      colorInput.value = cssOf(bg.color);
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
    btnSky.disabled = true;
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

    flip: (): void => {
      if (!ready) return;
      const target = history.flipTarget();
      if (target === undefined) return;
      o.onBackground(target, "flip");
    },
  };
};
