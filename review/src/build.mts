import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { build, context, type Metafile, type Plugin } from "esbuild";
import ts from "typescript";

export type BundleReport = { arrow: boolean; holds: string[] };

type Script = { hash: string; js: Uint8Array };
export type PageBundle = Script & { worker?: Script; report: BundleReport; importer?: string };

export type PageBuild = {
  rebuild: () => Promise<PageBundle>;
  changed?: () => boolean;
  dispose: () => Promise<void>;
};

type ResolvedPkg = { entry: string; root: string };

const reviewDir = resolve(import.meta.dirname, "..");
const page = (file: string) => resolve(import.meta.dirname, "page", file);
const ENTRIES = { main: page("main.ts"), compare: page("compare/main.ts"), doorway: page("doorway/main.ts"),
  repaint: page("repaint/main.ts"), stand: page("stand/main.ts") };
const coreSrcDir = resolve(reviewDir, "..", "core", "src");

// A Windows drive alias can keep a pack below a parent that the bundler cannot list.
// Resolve linked source directories first. Use the alias only for the same physical directory.
function packSource(src: string): string {
  if (process.platform !== "win32" || !existsSync(src)) return src;
  const drive = resolve(reviewDir, sep), base = realpathSync.native(drive);
  if (drive === base) return src;
  const physical = realpathSync.native(src), rel = relative(base, physical);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep)) return src;
  const alias = resolve(drive, rel);
  return realpathSync.native(alias) === physical ? alias : src;
}

const safeRealpath = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

type PkgJson = {
  name?: unknown;
  version?: unknown;
  main?: unknown;
  module?: unknown;
  exports?: Record<string, unknown>;
};

const readPkgJson = (pkgJsonPath: string): PkgJson | null => {
  try {
    return JSON.parse(readFileSync(pkgJsonPath, "utf8")) as PkgJson;
  } catch {
    return null;
  }
};

const exportTarget = (entry: unknown): string | undefined => {
  if (typeof entry === "string") return entry;
  if (entry && typeof entry === "object") {
    const rec = entry as Record<string, unknown>;
    if (typeof rec.import === "string") return rec.import;
    if (typeof rec.default === "string") return rec.default;
  }
  return undefined;
};

const resolveExportPath = (pkgRoot: string, subpath: string, fallbackRel: string): string => {
  const pkg = readPkgJson(resolve(pkgRoot, "package.json"));
  const rel = exportTarget(pkg?.exports?.[subpath]) ?? fallbackRel;
  return safeRealpath(resolve(pkgRoot, rel));
};

const findPackageRoot = (pkgName: string, fromDir: string): { root: string; resolved?: string } | null => {
  const req = createRequire(resolve(fromDir, "package.json"));

  // First try Node's resolver for packages with a CJS or default export.
  try {
    const resolved = req.resolve(pkgName);
    let cur = dirname(resolved);
    while (true) {
      const pkgJsonPath = resolve(cur, "package.json");
      if (existsSync(pkgJsonPath) && readPkgJson(pkgJsonPath)?.name === pkgName) {
        return { root: safeRealpath(cur), resolved: safeRealpath(resolved) };
      }
      const parent = dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    return { root: safeRealpath(dirname(resolved)), resolved: safeRealpath(resolved) };
  } catch {
    // ESM-only packages without a require condition (such as @sparkjsdev/radix) fail req.resolve(pkgName).
  }

  try {
    const pkgJsonPath = req.resolve(`${pkgName}/package.json`);
    return { root: safeRealpath(dirname(pkgJsonPath)) };
  } catch {
    // Fall through to manual node_modules walk.
  }

  let dir = resolve(fromDir);
  while (true) {
    const pkgDir = resolve(dir, "node_modules", pkgName);
    const pkgJsonPath = resolve(pkgDir, "package.json");
    if (existsSync(pkgJsonPath) && readPkgJson(pkgJsonPath)?.name === pkgName) {
      return { root: safeRealpath(pkgDir) };
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
};

const resolvePackageEsm = (pkgName: string, fromDir: string): ResolvedPkg | null => {
  const found = findPackageRoot(pkgName, fromDir);
  if (!found) return null;
  const pkg = readPkgJson(resolve(found.root, "package.json"));
  const esmRel =
    exportTarget(pkg?.exports?.["."]) ??
    (typeof pkg?.module === "string" ? pkg.module : undefined) ??
    (typeof pkg?.main === "string" ? pkg.main : undefined);
  if (esmRel) {
    const candidate = resolve(found.root, esmRel);
    if (existsSync(candidate)) {
      return { entry: safeRealpath(candidate), root: found.root };
    }
  }
  if (found.resolved) {
    return { entry: found.resolved, root: found.root };
  }
  return null;
};

const resolvePreferredPackage = (pkgName: string, projectDir: string): ResolvedPkg => {
  const fromProject = resolvePackageEsm(pkgName, projectDir);
  if (fromProject) return fromProject;
  const fromReview = resolvePackageEsm(pkgName, reviewDir);
  if (fromReview) return fromReview;
  throw new Error(`could not resolve ${pkgName} from ${projectDir} or ${reviewDir}`);
};

const resolvePhonePath = (projectSrc: string): { path: string; fromCore: boolean } => {
  const projectPhone = resolve(projectSrc, "phone.ts");
  if (existsSync(projectPhone)) return { path: projectPhone, fromCore: false };
  const corePhone = resolve(coreSrcDir, "phone.ts");
  if (existsSync(corePhone)) return { path: corePhone, fromCore: true };
  return { path: projectPhone, fromCore: false };
};

const isRadixPhoneFile = (phonePath: string): boolean => {
  if (!existsSync(phonePath)) return false;
  try {
    return /\bENGINE_KIND\s*=\s*["']radix["']/.test(readFileSync(phonePath, "utf8"));
  } catch {
    return false;
  }
};

export const reviewEngineKind = (root: string): "radix" | "spark" =>
  isRadixPhoneFile(resolvePhonePath(resolve(root, "src")).path) ? "radix" : "spark";

// Range requests share the digest until this installation changes.
const radixHashes = new Map<string, { size: number; mtimeMs: number; hash: Buffer }>();

// Use the same package resolution as the page, including review's fallback.
export function scanCacheKey(root: string) {
  try {
    const decoder = readFileSync(resolve(root, "src", "plyStream.ts"));
    if (!decoder.includes("loadScanCache") || reviewEngineKind(root) !== "radix") return;
    const radix = resolvePreferredPackage("@sparkjsdev/radix", root);
    const version = readPkgJson(resolve(radix.root, "package.json"))?.version;
    if (typeof version !== "string") return;
    const path = resolve(radix.root, "dist/radix-core.module.js");
    const { size, mtimeMs } = statSync(path);
    let core = radixHashes.get(path);
    if (!core || core.size !== size || core.mtimeMs !== mtimeMs) {
      core = { size, mtimeMs, hash: createHash("sha256").update(readFileSync(path)).digest() };
      radixHashes.set(path, core);
    }
    return createHash("sha256").update(decoder).update(version).update(core.hash).digest("hex");
  } catch { /* No usable project decoder or Radix package. */ }
}

export const reviewPhoneSource = (source: string): string => {
  const names = ["makeDof", "refTargetSize", "maxSplatRadius", "createSensorPass", "createIspPass", "createBloom"];
  const available = names.map(name => `typeof ${name} === "function"`).join(" && ");
  return source + `\nexport const reviewOptics = ${available} ? { ${names.join(", ")}, ...(typeof createFitLayer === "function" && { createFitLayer }) } : undefined;\n`;
};

const literalCue = (el: ts.Expression) => {
  if (!ts.isObjectLiteralExpression(el)) return;
  // A later spread or computed key could override a literal kind.
  const kind = el.properties.findLast(prop =>
    ts.isSpreadAssignment(prop) || ts.isComputedPropertyName(prop.name) ||
    ((ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) && prop.name.text === "kind"));
  if (!kind || !ts.isPropertyAssignment(kind) || ts.isComputedPropertyName(kind.name)) return;
  if (ts.isStringLiteralLike(kind.initializer)) return { el, kind: kind.initializer.text };
};

const blankedMorph = (el: ts.ObjectLiteralExpression, file: ts.SourceFile): string => {
  const live = new Set<ts.Node>();
  for (const prop of el.properties) {
    if (!ts.isPropertyAssignment(prop) || !(ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))) continue;
    if (["radius", "softness", "style"].includes(prop.name.text)) live.add(prop.initializer);
  }

  // Fold line breaks between tokens, including line comments, without editing string contents.
  let text = "";
  let end = el.getStart(file);
  const append = (node: ts.Node): void => {
    const blank = live.has(node);
    if (!blank && !ts.isToken(node)) {
      node.getChildren(file).forEach(append);
      return;
    }
    const gap = file.text.slice(end, node.getStart(file));
    text += /[\r\n]/.test(gap) ? " " : gap;
    text += blank ? "0" : node.getText(file);
    end = node.end;
  };
  append(el);
  return text;
};

/**
 * Arrow graphics import motion.ts, which brings blocking.ts into the page bundle. Motion reads only the morph cues
 * from EFFECTS, in order. The engine gets the full stack and live Morph Lab values from film.json. Keep just those
 * cues and blank their live fields in the bundle copy so unrelated edits leave the bundle hash alone.
 * Leave the whole array untouched unless it is a plain literal and every element has a known literal kind.
 */
export const blankMorphLabValues = (source: string): string => {
  const file = ts.createSourceFile("blocking.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const cuts: { start: number; end: number; text: string }[] = [];
  for (const stmt of file.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || decl.name.text !== "EFFECTS") continue;
      let init: ts.Expression | undefined = decl.initializer;
      while (init && (ts.isAsExpression(init) || ts.isSatisfiesExpression(init) || ts.isParenthesizedExpression(init))) init = init.expression;
      if (!init || !ts.isArrayLiteralExpression(init)) continue;
      const cues = init.elements.map(literalCue);
      if (!cues.every(cue => cue !== undefined)) continue;
      // esbuild preserves multiline array layout. Even one leftover newline can change the bundle hash.
      const morphs = cues.filter(cue => cue.kind === "morph").map(cue => blankedMorph(cue.el, file));
      cuts.push({ start: init.getStart(file), end: init.end, text: `[${morphs.join(", ")}]` });
    }
  }
  let out = source;
  for (const cut of cuts.sort((a, b) => b.start - a.start)) out = out.slice(0, cut.start) + cut.text + out.slice(cut.end);
  return out;
};

/** esbuild keeps quoted keys in graphics written by the editor. Sign text can also contain code. */
export const hasArrowGraphic = (js: string): boolean => {
  if (!js.includes("arrow")) return false;
  const file = ts.createSourceFile("gfx.js", js, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  const containsArrow = (node: ts.Node): boolean => {
    if (ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
        node.name.text === "kind" && ts.isStringLiteralLike(node.initializer) && node.initializer.text === "arrow") {
      return true;
    }
    return ts.forEachChild(node, containsArrow) ?? false;
  };
  return containsArrow(file);
};
export const motionStub = 'throw new Error("arrow graphics need the walk, which this page bundle leaves out");';

/** The data files a pack's page reads as they are: measured heights, and the engine's own table of designs. */
const PACK_DATA = new Set(["floor.json", "floors.json", "originalDesigns.json"]);

const createReviewPlugin = (
  projectSrc: string,
  threePkg: ResolvedPkg,
  sparkPkg: ResolvedPkg,
  radixPkg: ResolvedPkg,
  hasArrow: () => boolean,
  forPack = false,
): Plugin => ({
  name: "splat-review-resolve",
  setup(build) {
    const optNamespace = "splat-review-optional";
    const stubNamespace = "splat-review-no-walk";
    // A dynamic import can put its source path in the bundle even without comments.
    // Only the review window requests measurements. A pack needs no profiler.
    if (forPack) build.onResolve({ filter: /^\.\/measure\.ts$/ }, args => {
      if (args.importer === page("view.ts")) return { path: "measure", namespace: optNamespace };
    });
    build.onResolve({ filter: /^\.\/motion(\.ts)?$/ }, args => {
      if (args.kind === "dynamic-import" && !hasArrow()) return { path: "motion", namespace: stubNamespace };
    });
    build.onLoad({ filter: /.*/, namespace: stubNamespace }, () => ({ contents: motionStub }));

    // Pin all three entry points and subpaths to the single resolved three installation
    // so three, three/webgpu, and three/tsl share one three.core.js in the bundle.
    build.onResolve({ filter: /^three$/ }, () => ({ path: threePkg.entry }));
    build.onResolve({ filter: /^three\/webgpu$/ }, () => ({
      path: resolveExportPath(threePkg.root, "./webgpu", "build/three.webgpu.js"),
    }));
    build.onResolve({ filter: /^three\/tsl$/ }, () => ({
      path: resolveExportPath(threePkg.root, "./tsl", "build/three.tsl.js"),
    }));
    build.onResolve({ filter: /^three\/addons\/(.+)$/ }, (args) => {
      const sub = args.path.slice("three/addons/".length);
      return { path: safeRealpath(resolve(threePkg.root, "examples", "jsm", sub)) };
    });
    build.onResolve({ filter: /^three\/examples\/jsm\/(.+)$/ }, (args) => {
      const sub = args.path.slice("three/examples/jsm/".length);
      return { path: safeRealpath(resolve(threePkg.root, "examples", "jsm", sub)) };
    });
    build.onResolve({ filter: /^three\/src\/(.+)$/ }, (args) => {
      const sub = args.path.slice("three/src/".length);
      return { path: safeRealpath(resolve(threePkg.root, "src", sub)) };
    });
    build.onResolve({ filter: /^@sparkjsdev\/spark$/ }, () => ({ path: sparkPkg.entry }));
    build.onResolve({ filter: /^@sparkjsdev\/radix$/ }, () => ({ path: radixPkg.entry }));
    build.onResolve({ filter: /^@sparkjsdev\/radix\/core$/ }, () => ({
      path: resolveExportPath(radixPkg.root, "./core", "dist/radix-core.module.js"),
    }));

    build.onResolve({ filter: /^@project\/(gfxItems|gfx|gfxResolve|gfxDesign|fxlib|compareDraw|compare)\.ts$/ }, (args) => {
      const rel = args.path.slice("@project/".length);
      const target = resolve(projectSrc, rel);
      // Packs refuse graphics. Leave out the film's brand (gfxItems) and bundled fonts (gfx).
      if (existsSync(target) && !(forPack && (rel === "gfxItems.ts" || rel === "gfx.ts"))) {
        return { path: target };
      }
      return { path: args.path, namespace: optNamespace };
    });

    build.onResolve({ filter: /^@project\/plyStream\.ts$/ }, args => {
      const path = resolve(projectSrc, "plyStream.ts");
      if (existsSync(path) && isRadixPhoneFile(resolvePhonePath(projectSrc).path)) return { path };
      return { path: args.path, namespace: optNamespace };
    });

    build.onResolve({ filter: /^@project\/glow\.tsl\.ts$/ }, (args) => {
      const phone = resolvePhonePath(projectSrc);
      if (!isRadixPhoneFile(phone.path)) {
        return { path: args.path, namespace: optNamespace };
      }
      const target = resolve(projectSrc, "glow.tsl.ts");
      if (existsSync(target)) {
        return { path: target };
      }
      if (phone.fromCore) {
        const coreGlow = resolve(coreSrcDir, "glow.tsl.ts");
        if (existsSync(coreGlow)) return { path: coreGlow };
      }
      return { path: args.path, namespace: optNamespace };
    });

    build.onResolve({ filter: /^@project\/(.+)$/ }, (args) => {
      const rel = args.path.slice("@project/".length);
      if (rel === "phone.ts") {
        return { path: resolvePhonePath(projectSrc).path };
      }
      return { path: resolve(projectSrc, rel) };
    });

    // Only motion's morph cues belong in the bundle's copy of EFFECTS (see blankMorphLabValues).
    build.onLoad({ filter: /[\\/]blocking\.ts$/ }, (args) => {
      if (resolve(args.path) !== resolve(projectSrc, "blocking.ts")) return;
      return { loader: "ts", contents: blankMorphLabValues(readFileSync(args.path, "utf8")) };
    });

    // Recording a completed calibration can change the placeholder and survey notes alone.
    // Keep file locations and prose out of the live room module so those updates leave the
    // timeline mounted. Numeric calibration and every additional place still reach the engine.
    if (!forPack) build.onLoad({ filter: /[\\/]scene\.json$/ }, args => {
      if (resolve(args.path) !== resolve(projectSrc, "scene.json")) return;
      const scene = JSON.parse(readFileSync(args.path, "utf8").replace(/^\uFEFF/, ""));
      delete scene.TODO;
      delete scene.ply;
      if (scene.room) delete scene.room.note;
      return { loader: "json", contents: JSON.stringify(scene) };
    });

    // scene.json also holds where the scan is on this computer, and names and notes. A pack's page gets the numbers.
    // Every scene.json is cut down, wherever it is: a project behind a link has another path here. Any other data
    // file of the project stops the pack until it is known to hold nothing private.
    if (forPack) build.onLoad({ filter: /\.json$/ }, args => {
      const name = basename(args.path);
      if (PACK_DATA.has(name)) return;
      if (name !== "scene.json") return { errors: [{ text: `The page would carry ${name}, which a pack does not allow.` }] };
      const { scale, flipX, rot, floor, room, far, extSplats } = JSON.parse(readFileSync(args.path, "utf8").replace(/^\uFEFF/, ""));
      return { loader: "json", contents: JSON.stringify({ scale, flipX, rot, floor, room: { C: room?.C, A: room?.A, N: room?.N }, far, extSplats }) };
    });

    // Expose the project's optical pass factories only in the review bundle. The
    // depth-of-field modifier is private to phone.ts and captures the focal length.
    build.onLoad({ filter: /[\\/]phone\.ts$/ }, args => {
      const source = readFileSync(args.path, "utf8");
      if (!isRadixPhoneFile(args.path)) return;
      return { loader: "ts", contents: reviewPhoneSource(source) };
    });

    build.onLoad({ filter: /.*/, namespace: optNamespace }, (args) => {
      if (args.path === "measure") return { contents: "export const measureFrames = undefined;" };
      if (args.path === "@project/compareDraw.ts") return { contents: "export const createComparison = undefined;" };
      if (args.path === "@project/compare.ts") return { contents: "export {};" };
      if (args.path === "@project/plyStream.ts") return { contents: "export {};" };
      if (args.path === "@project/gfxItems.ts") {
        return { contents: "export const GFX = { items: [] };\n", loader: "js" };
      }
      if (args.path === "@project/gfxResolve.ts") {
        return { contents: "export const resolveGfx = (cfg) => cfg;\n", loader: "js" };
      }
      if (args.path === "@project/gfxDesign.ts") {
        return { contents: "export const needsFit = () => false;\n", loader: "js" };
      }
      if (args.path === "@project/fxlib.ts" || args.path === "@project/glow.tsl.ts") {
        return { contents: "export const createSkyQuad = undefined;\n", loader: "js" };
      }
      return {
        contents: "export const buildGfx = async () => ({ update() {}, setVisible() {}, objects: [] });\n",
        loader: "js",
      };
    });
  },
});

const describeBundle = (root: string, inputs: Metafile["inputs"], arrow: boolean) => {
  const projectPath = (path: string) => relative(root, resolve(path)).split(sep).join("/");
  const files = Object.keys(inputs);
  const paths = new Set(files.map(projectPath));
  const holds = ["src/blocking.ts", "src/motion.ts"].filter(path => paths.has(path));
  const report = { arrow, holds };
  if (arrow || !holds.length) return { report };
  const importer = files.find(file => inputs[file].imports.some(dep => !dep.external && projectPath(dep.path) === holds[0]));
  return { report, importer: importer && projectPath(importer) };
};

const script = (js: Uint8Array): Script => ({ js, hash: createHash("sha256").update(js).digest("hex") });

/** Where the page's copy of a package is: the project's own, else the review window's. */
export const pagePackage = (name: string, projectDir: string): string => resolvePreferredPackage(name, resolve(projectDir)).root;

/** `stand` is the viewer page of a pack. Its bytes leave this machine, so esbuild's path comments are taken out. */
export const createPageBuild = async (projectDir: string, entry: keyof typeof ENTRIES = "main"): Promise<PageBuild> => {
  const root = resolve(projectDir);
  const src = resolve(root, "src"), projectSrc = entry === "stand" ? packSource(src) : src;
  const threePkg = resolvePreferredPackage("three", root);
  const sparkPkg = resolvePreferredPackage("@sparkjsdev/spark", root);
  const radixPkg = resolvePreferredPackage("@sparkjsdev/radix", root);

  let arrow = false;
  const plugins = [createReviewPlugin(projectSrc, threePkg, sparkPkg, radixPkg, () => arrow, entry === "stand")];
  const packOptions = entry === "stand" && { minifyWhitespace: true };
  const buildWorker = async (): Promise<Script | undefined> => {
    if (!existsSync(resolve(projectSrc, "plyWorker.ts")) || reviewEngineKind(root) !== "radix") return;
    try {
      const result = await build({
        entryPoints: ["@project/plyWorker.ts"], plugins, bundle: true,
        format: "esm", target: "es2022", write: false, logLevel: "silent", ...packOptions,
      });
      return script(result.outputFiles[0].contents);
    } catch (error) {
      console.warn("[review] Could not build the scan worker. Using the streaming loader.", error);
    }
  };
  const ctx = await context({
    dropLabels: entry === "compare" ? [] : ["splatComparePage"],
    entryPoints: [ENTRIES[entry]],
    bundle: true,
    loader: { ".woff2": "dataurl" }, // the project's src/fonts/
    format: "iife",
    target: "es2022",
    write: false,
    logLevel: "silent",
    metafile: true,
    plugins,
    ...packOptions,
  });

  // The comparison has no watcher of its own. Check its actual input files
  // on request, including page modules that the project watcher cannot see.
  const inputs = new Map<string, number | undefined>();
  const companion = entry === "compare" || entry === "doorway" || entry === "repaint";
  const stamp = (path: string) => statSync(path, { throwIfNoEntry: false })?.mtimeMs;
  return {
    ...(companion && { changed: () => {
      for (const [path, time] of inputs) if (stamp(path) !== time) return true;
      return false;
    } }),
    rebuild: async () => {
      // Export only GFX so the template's unused EXAMPLE items are shaken out.
      const detection = await build({
        stdin: { contents: 'export { GFX } from "@project/gfxItems.ts"', resolveDir: root },
        plugins, bundle: true, write: false, format: "esm", target: "es2022",
        treeShaking: true, minify: false, logLevel: "silent",
      });
      arrow = hasArrowGraphic(detection.outputFiles[0].text);
      const res = await ctx.rebuild();
      const out = res.outputFiles?.[0];
      if (!out) {
        throw new Error("esbuild produced no output for page bundle");
      }
      if (companion) {
        inputs.clear();
        for (const path of Object.keys(res.metafile.inputs)) {
          if (!path.startsWith("splat-review-") && !path.includes("node_modules/")) inputs.set(path, stamp(path));
        }
      }
      const worker = companion ? undefined : await buildWorker();
      return { ...script(out.contents), worker, ...describeBundle(root, res.metafile.inputs, arrow) };
    },
    dispose: async (): Promise<void> => {
      await ctx.dispose();
    },
  };
};
