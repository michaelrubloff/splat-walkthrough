import type { Library, LibraryEntry } from "../library.mts";
import type { Mark } from "../film-types.ts";
import { filterEntry, matchesQuery } from "./libraryFilter.ts";
import { byFamily } from "../libraryModes.ts";

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (className) el.className = className;
  return el;
}

function action(label: string, click: () => void) {
  const button = element("button", label, "btn");
  button.type = "button";
  button.addEventListener("click", click);
  return button;
}

function moments(items: Mark[], jump: (t: number) => void) {
  const list = element("ul", undefined, "library-moments");
  for (const mark of items) {
    const row = element("li");
    const time = action(`${mark.t.toFixed(2)} s`, () => jump(mark.t));
    time.setAttribute("aria-label", `Go to ${mark.label} at ${time.textContent}`);
    row.append(time, " ", mark.label);
    list.append(row);
  }
  return list;
}

function thumbnail(url: string | null) {
  const picture = element("span", undefined, "library-picture");
  if (url) {
    const img = element("img");
    img.alt = "";
    img.loading = "lazy";
    img.addEventListener("error", () => img.remove(), { once: true });
    img.src = url;
    picture.append(img);
  }
  return picture;
}

function example(line: string) {
  const code = element("pre");
  code.append(element("code", line));
  const status = element("span");
  status.setAttribute("role", "status");
  const copy = action("Copy", async () => {
    try {
      await navigator.clipboard.writeText(line);
      status.textContent = "Copied.";
    } catch {
      status.textContent = "Select the example and copy it.";
    }
  });
  const block = element("div", undefined, "library-example");
  block.append(code, copy, " ", status);
  return block;
}

function familyGroup(name: string, count: number, grid: HTMLElement, open: boolean) {
  const family = element("details", undefined, "library-family");
  family.open = open;
  family.append(element("summary", `${name} (${count})`), grid);
  return family;
}

function card(entry: LibraryEntry, jump: (t: number) => void, expandFamilies: boolean) {
  const box = element("details", undefined, "library-card");
  box.dataset.id = entry.id;
  const face = element("summary");
  const copy = element("span", undefined, "library-card-copy");
  copy.append(element("strong", entry.name), element("span", entry.description),
    element("small", entry.uses.length ? "Used in this film" : "Unused in this film"));
  face.append(thumbnail(entry.thumbnail), copy);
  box.append(face);
  box.addEventListener("toggle", () => {
    if (!box.open || box.childElementCount > 1) return;
    const detail = element("div", undefined, "library-detail");
    if (entry.designs?.length) {
      const grid = element("div", undefined, "library-modes");
      for (const design of entry.designs) {
        const tile = element("div", undefined, "library-mode library-design");
        if (design.thumb) tile.append(thumbnail(design.thumb));
        tile.append(element("strong", design.name), element("code", design.id));
        grid.append(tile);
      }
      detail.append(element("h3", "Designs"), grid);
    }
    for (const group of entry.modeGroups ?? []) {
      const grid = element("div", undefined, "library-modes");
      for (const mode of group.modes) {
        const tile = element("details", undefined, "library-mode");
        const face = element("summary");
        face.append(thumbnail(mode.thumbnail), element("strong", mode.label), element("code", mode.id));
        tile.append(face);
        tile.addEventListener("toggle", () => {
          if (tile.open && tile.childElementCount === 1) tile.append(example(mode.example));
        });
        grid.append(tile);
      }
      detail.append(familyGroup(group.family, group.modes.length, grid, expandFamilies));
    }
    const table = element("table");
    table.append(element("caption", "Settings"));
    const headers = table.createTHead().insertRow();
    for (const name of ["Name", "Type", "Default", "What it does"]) headers.append(element("th", name));
    const body = table.createTBody();
    for (const s of entry.settings) {
      const row = body.insertRow();
      for (const value of [s.name, s.type, s.default, s.description]) row.insertCell().textContent = value;
    }
    const scroll = element("div", undefined, "library-table");
    scroll.append(table);
    detail.append(scroll);
    if (entry.patternDefaults) {
      const defaults = element("details", undefined, "library-family");
      defaults.append(element("summary", "Default pattern settings"), element("pre", JSON.stringify(entry.patternDefaults, null, 2)));
      detail.append(defaults);
    }
    if (entry.example) {
      detail.append(element("h3", "Example for src/blocking.ts"));
      if (entry.exampleNote) detail.append(element("p", entry.exampleNote));
      detail.append(example(entry.example));
    }
    detail.append(element("p", `Read ${entry.lesson}.`),
      element("h3", "Used in this film"), entry.uses.length ? moments(entry.uses, jump) : element("p", "No uses in this film."));
    box.append(detail);
  });
  return box;
}

export function createLibraryView(change: (open: boolean, time?: number) => void) {
  const review = document.querySelector<HTMLButtonElement>("#tab-review")!;
  const library = document.querySelector<HTMLButtonElement>("#tab-library")!;
  const panel = document.querySelector<HTMLElement>("#library-panel")!;
  const stage = document.querySelector<HTMLElement>("main.stage-wrap")!;
  const search = element("input");
  search.type = "search";
  search.placeholder = "Search names, designs, modes or families";
  search.setAttribute("aria-label", "Search the library");
  const results = element("div");
  const notice = element("p");
  notice.setAttribute("role", "status");
  notice.hidden = true;
  panel.append(element("h1", "Film library"), search, notice, results);

  let active = false;
  let data: Library | undefined;
  let request = 0;
  const switchView = (open: boolean, time?: number) => {
    if (active === open) return;
    active = open;
    document.body.classList.toggle("library-open", open);
    panel.hidden = !open;
    review.setAttribute("aria-pressed", String(!open));
    library.setAttribute("aria-pressed", String(open));
    change(open, time);
    if (open) {
      search.focus();
      void refresh();
    } else {
      ++request;
      stage.focus({ preventScroll: true });
    }
  };
  const jump = (t: number) => switchView(false, t);
  function render() {
    if (!data) return;
    const openIds = new Set(Array.from(results.querySelectorAll<HTMLDetailsElement>("details[open]"), d => d.dataset.id));
    results.replaceChildren();
    const query = search.value.trim().toLowerCase();
    for (const group of new Set(data.entries.map(e => e.group))) {
      const entries = data.entries.filter(e => e.group === group)
        .map(e => filterEntry(e, query)).filter((e): e is LibraryEntry => !!e);
      if (!entries.length) continue;
      results.append(element("h2", group));
      for (const [family, members] of byFamily(entries, entry => entry.family ?? "")) {
        const grid = element("div", undefined, "library-grid");
        for (const entry of members) {
          const expand = !!query && !data.entries.includes(entry);
          const item = card(entry, jump, expand);
          grid.append(item);
          if (expand || openIds.has(entry.id)) item.open = true;
        }
        results.append(family ? familyGroup(family, members.length, grid, true) : grid);
      }
    }
    const filmRows = data.filmRows.filter(row => matchesQuery(query, "This film", row.name, ...row.moments.map(m => m.label)));
    if (!query || filmRows.length) {
      results.append(element("h2", "This film"));
      if (!filmRows.length) results.append(element("p", "This film has no project marks."));
      for (const row of filmRows) results.append(element("h3", row.name), moments(row.moments, jump));
    }
    if (!results.childElementCount) results.append(element("p", "No matches."));
  }
  async function refresh() {
    if (!active) return;
    const id = ++request;
    if (!data) {
      notice.textContent = "Loading library…";
      notice.hidden = false;
    }
    try {
      const response = await fetch("api/library", { cache: "no-store" });
      if (!response.ok) {
        const body = response.headers.get("content-type")?.includes("application/json")
          ? await response.json().catch(() => null) : null;
        throw new Error(body?.error || response.statusText || `HTTP ${response.status}`);
      }
      const next: Library = await response.json();
      if (id !== request) return;
      data = next;
      notice.hidden = true;
      notice.replaceChildren();
      render();
    } catch (err) {
      if (id !== request) return;
      notice.hidden = false;
      notice.replaceChildren(`Could not load the library. ${err instanceof Error ? err.message : String(err)} `,
        action("Try again", () => void refresh()));
    }
  }
  library.addEventListener("click", () => switchView(true));
  review.addEventListener("click", () => switchView(false));
  search.addEventListener("input", render);
  return { get active() { return active; }, refresh };
}
