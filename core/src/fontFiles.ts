// The font files that ship with the starter (src/fonts/; sources, hashes and licenses in src/fonts/NOTICE.md).
// Only a bundled page can import this module: Node has no loader for .woff2. src/fonts.ts imports it when it needs it.
import archivo800 from "./fonts/archivo-latin-800.woff2";
import archivo from "./fonts/archivo-latin-wght.woff2";
import sourceSans500 from "./fonts/source-sans-3-latin-500.woff2";
import sourceSans from "./fonts/source-sans-3-latin-wght.woff2";

/** The characters in every file here, as the font service's stylesheet lists them for its latin files. */
export const LATIN =
  "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD";

/** The variable files: the branding layer's two families, at any weight. */
export const ARCHIVO = { family: "Archivo", url: archivo };
export const SOURCE_SANS = { family: "Source Sans 3", url: sourceSans };

// The first match wins. The single-weight files are the ones the graphics have always been drawn with; the variable
// files give the same letters to within a thousandth of an em, at the weights that have no file of their own.
const FACES = [
  { family: "Archivo", from: 800, to: 800, url: archivo800 },
  { family: "Source Sans 3", from: 500, to: 500, url: sourceSans500 },
  { ...ARCHIVO, from: 100, to: 900 },
  { ...SOURCE_SANS, from: 200, to: 900 },
];

/** The address of the bundled file for a family and weight, or undefined when none ships. */
export const bundledFont = (family: string, weight: number): string | undefined =>
  FACES.find((f) => f.family === family && weight >= f.from && weight <= f.to)?.url;
