// node review/scripts/doorway.mts <trusted-project> <preset.json|--control> <new-folder>
import { createDraft } from "../src/doorwayDraft.mts";

const [project, file, output, ...extra] = process.argv.slice(2);
try {
  if (!project || !file || !output || extra.length)
    throw Error("Usage: node review/scripts/doorway.mts <project> <preset.json|--control> <new-folder>");
  const draft = await createDraft(project, file === "--control" ? null : file, output, process.env.PYTHON);
  console.log(JSON.stringify(draft, null, 2));
} catch (error) {
  console.error("Doorway draft failed.", error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
