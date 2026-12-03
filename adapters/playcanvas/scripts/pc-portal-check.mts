// Preflight checks the project's live scene, blocking and graphics through the same guard as the render page.
import { FILM } from "../src/portalState.ts";
import { FX } from "../src/fxState.ts";
import { GFX } from "../src/gfxItems.ts";
import { portalScope } from "../src/pc/portal-scope.ts";

const [dof, width, height] = process.argv.slice(2);
try {
  portalScope(FILM, GFX.items.length, FX?.items.length ?? 0, { dof, width: Number(width), height: Number(height) });
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
