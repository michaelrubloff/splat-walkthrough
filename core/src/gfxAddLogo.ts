import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";

const RULE = "/public/logos/";

/** Keep the user's logo out of the repository: the folder is ignored before anything is put in it. */
function ignoreLogos(root: string) {
  const file = join(root, ".gitignore");
  const previous = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (previous.split(/\r?\n/).includes(RULE)) return;
  const eol = previous.includes("\r\n") ? "\r\n" : "\n";
  writeFileSync(file, previous + (previous && !previous.endsWith("\n") ? eol : "") + RULE + eol);
}

/**
 * The user's logo (gfx-add --logo) copied into the project's public/logos/ under its piece's name. The file itself is
 * not opened, changed or redrawn. Returns the name a figure's `logo` takes.
 */
export function copyLogo(source: string, piece: string, root = "."): string {
  if (!/^[\w-]+$/.test(piece)) throw new Error(`invalid piece name "${piece}" for a logo`);
  const ext = extname(source).toLowerCase();
  if (![".png", ".webp", ".svg"].includes(ext)) throw new Error("--logo needs a .png, .webp or .svg picture of the logo on a transparent background");
  if (!existsSync(source) || !statSync(source).isFile()) throw new Error(`--logo ${source}: no such file`);
  const folder = join(root, "public", "logos"), file = piece + ext, target = join(folder, file);
  ignoreLogos(root);
  mkdirSync(folder, { recursive: true });
  if (!existsSync(target) || realpathSync(source) !== realpathSync(target)) copyFileSync(source, target);
  return file;
}
