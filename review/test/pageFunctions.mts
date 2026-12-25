import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";

/**
 * Run the named top-level functions of main.ts, which cannot be imported without a page. `context` stands in for the
 * rest of the file and keeps what they assign. A dynamic import calls context.require.
 */
export function pageFunctions(names: string[], context: Record<string, unknown>) {
  const file = ts.createSourceFile("main.ts", readFileSync(new URL("../src/page/main.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest);
  const code = file.statements.filter(s => ts.isFunctionDeclaration(s) ? names.includes(s.name!.text) : ts.isVariableStatement(s) &&
    s.declarationList.declarations.some(d => names.includes(d.name.getText(file)))).map(s => s.getText(file)).join("\n");
  const js = ts.transpileModule(code + "\nObject.assign(api, {" + names.join(",") + "});", {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const api: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
  runInNewContext(js, Object.assign(context, { api, exports: {} }), { timeout: 10_000 });
  return api;
}
