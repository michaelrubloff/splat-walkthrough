// Run with: node scripts/fxcheck.mts
// The film's effects (src/blocking.ts EFFECTS), checked against the walk before anything is rendered: each one's
// numbers are sane, it starts inside the film, its anchor is somewhere the lens can see it from, and nothing it needs
// is missing (a far plane beyond the stars, a backdrop for a night with no sky). Prints when each is at work.
// Exit code 1 on a FAIL. A film with no effects passes with one line.
import { fxFor } from "../src/fxState.ts";
import { checkFx } from "./fxRules.mts";

const film = fxFor();
const bad = checkFx(film, (status, msg) => console.log(`${status.padEnd(5)} ${msg}`));
if (bad && film.fx) console.log(`FAIL  ${bad} problem(s)`);
process.exitCode = bad ? 1 : 0;
