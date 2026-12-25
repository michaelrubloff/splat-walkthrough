/**
 * The graphics' fonts, loaded here so that every engine draws the same glyphs, each registered under a name of its
 * own. Archivo and Source Sans 3 come from the project's own files (src/fonts/), so they need no network. Any other
 * family named in cfg.fonts is fetched from Google Fonts (its latin file) once per render.
 * A fallback font would be baked into the textures without a word (document.fonts.check is true for a family nobody
 * has loaded), so anything short of a loaded face stops the render ([gfx-font]).
 */
export const loadFont = async (alias: string, family: string, weight: number) => {
  const have = () => {
    let ok = false;
    document.fonts.forEach((f) => {
      if (f.family.replace(/["']/g, "") === alias && f.status === "loaded") ok = true;
    });
    return ok;
  };
  if (have()) return;
  const { bundledFont } = await import("./fontFiles.ts");
  const bundled = bundledFont(family, weight);
  const url = bundled ?? await fetchedFont(family, weight);
  const face = new FontFace(alias, `url(${url})`, { weight: String(weight) });
  if (bundled) await face.load();
  else await loadFetched(face, family, weight);
  // (TypeScript's DOM library has no FontFaceSet.add; every browser these engines run in does)
  (document.fonts as unknown as { add: (f: FontFace) => void }).add(face);
  if (!have()) throw new Error(`src/gfxItems.ts: the font "${family}" ${weight} did not load`);
};

/** How long the stylesheet, and then the font file, may take. AbortSignal keeps real time where a page's own timers wait
 *  for the film's ([hf-timers]). */
const FETCH_MS = 30_000;
const unfetched = (family: string, weight: number, err: unknown) =>
  new Error(`src/gfxItems.ts: could not fetch the font "${family}" ${weight} from Google Fonts (${String(err)}): check the family's name and the network, or use Archivo or Source Sans 3, which ship with the project`);

/** face.load() for a file on the network. It has no time limit of its own and its error does not name the font. */
const loadFetched = async (face: FontFace, family: string, weight: number) => {
  const limit = AbortSignal.timeout(FETCH_MS);
  try {
    await new Promise<unknown>((done, fail) => {
      limit.addEventListener("abort", () => fail(limit.reason), { once: true });
      face.load().then(done, fail);
    });
  } catch (err) {
    throw unfetched(family, weight, err);
  }
};

/** The latin file of a family that does not ship with the project. This is the only font request a render can make. */
const fetchedFont = async (family: string, weight: number): Promise<string> => {
  const css = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, "+")}:wght@${weight}&display=block`;
  let text: string;
  try {
    const r = await fetch(css, { signal: AbortSignal.timeout(FETCH_MS) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    text = await r.text();
  } catch (err) {
    throw unfetched(family, weight, err);
  }
  const m = /\/\* latin \*\/\s*@font-face\s*\{[^}]*?src:\s*url\(([^)]+)\)/.exec(text) ?? /@font-face\s*\{[^}]*?src:\s*url\(([^)]+)\)/.exec(text);
  if (!m) throw new Error(`src/gfxItems.ts: Google Fonts returned no font file for "${family}" ${weight}`);
  return m[1];
};
