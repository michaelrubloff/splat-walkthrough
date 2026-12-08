import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";

const REVIEW_ROOT = resolve(import.meta.dirname, "..");
const ALLOWED_EXT = /\.(?:ts|mts|json|css)$/;

type Violation = { file: string; line: number; specifier: string };

const collectTsFiles = (dir: string, out: string[] = []): string[] => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "fixtures") continue;
      collectTsFiles(full, out);
    } else if (entry.isFile() && /\.(?:ts|mts)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
};

const findMissingExtensions = (fileLabel: string, sourceText: string): Violation[] => {
  const sf = ts.createSourceFile(fileLabel, sourceText, ts.ScriptTarget.Latest, true);
  const violations: Violation[] = [];

  const checkSpecifier = (node: ts.Node, specifier: string): void => {
    if (!specifier.startsWith("./") && !specifier.startsWith("../")) return;
    if (ALLOWED_EXT.test(specifier)) return;
    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    violations.push({ file: fileLabel, line: line + 1, specifier });
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      checkSpecifier(node.moduleSpecifier, node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      checkSpecifier(node.moduleSpecifier, node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length > 0
    ) {
      const arg = node.arguments[0];
      if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) {
        checkSpecifier(arg, arg.text);
      }
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      checkSpecifier(node.argument.literal, node.argument.literal.text);
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  return violations;
};

test("every relative import and export in review/ keeps its file extension", () => {
  const files = [
    ...collectTsFiles(join(REVIEW_ROOT, "src")),
    ...collectTsFiles(join(REVIEW_ROOT, "test")),
    join(REVIEW_ROOT, "review.mts"),
  ];
  assert.equal(files.length > 0, true);

  const violations: Violation[] = [];
  for (const file of files) {
    const rel = relative(REVIEW_ROOT, file).replace(/\\/g, "/");
    violations.push(...findMissingExtensions(rel, readFileSync(file, "utf8")));
  }

  assert.equal(
    violations.length,
    0,
    `relative imports missing file extensions:\n${violations.map((v) => `  ${v.file}:${v.line}: ${v.specifier}`).join("\n")}`,
  );
});

test("findMissingExtensions catches relative imports, exports, and dynamic imports without extensions", () => {
  const sample = [
    'import { a } from "./ok.ts";',
    'import { b } from "../ok.mts";',
    'import data from "./data.json" with { type: "json" };',
    'import "./style.css";',
    'import { pkg } from "three";',
    'import { bad1 } from "./missing";',
    'export * from "../also-missing";',
    'const m = await import("./dyn-missing");',
    'type T = typeof import("../type-missing");',
    '// import { ignored } from "./in-comment";',
  ].join("\n");

  assert.deepEqual(findMissingExtensions("sample.ts", sample), [
    { file: "sample.ts", line: 6, specifier: "./missing" },
    { file: "sample.ts", line: 7, specifier: "../also-missing" },
    { file: "sample.ts", line: 8, specifier: "./dyn-missing" },
    { file: "sample.ts", line: 9, specifier: "../type-missing" },
  ]);
});
