// Preflight checks the project's live effects, scene and graphics through the same guard as the render page.
import { FILM } from "../src/portalState.ts";
import { FX } from "../src/fxState.ts";
import { GFX } from "../src/gfxItems.ts";
import { fxScope } from "../src/pc/fx-scope.ts";

const [dof, width, height] = process.argv.slice(2);
try {
  fxScope(FX, FILM, GFX.items.length, { dof, width: Number(width), height: Number(height) });
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
