import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { context, type Plugin } from "esbuild";

export type PageBuild = {
  rebuild: () => Promise<{ hash: string; js: Uint8Array }>;
  dispose: () => Promise<void>;
};

type ResolvedPkg = { entry: string; root: string };

const reviewDir = resolve(import.meta.dirname, "..");
const entryFile = resolve(import.meta.dirname, "page", "main.ts");
const coreSrcDir = resolve(reviewDir, "..", "core", "src");

const safeRealpath = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

const resolvePackageEsm = (pkgName: string, fromDir: string): ResolvedPkg | null => {
  const req = createRequire(resolve(fromDir, "package.json"));
  let resolved: string;
  try {
    resolved = req.resolve(pkgName);
  } catch {
    return null;
  }

  let cur = dirname(resolved);
  while (true) {
    const pkgJsonPath = resolve(cur, "package.json");
    if (existsSync(pkgJsonPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as {
          name?: unknown;
          module?: unknown;
          exports?: Record<string, unknown>;
        };
        if (pkg.name === pkgName) {
          const dotExport = pkg.exports?.["."];
          let esmRel: string | undefined;
          if (typeof dotExport === "string") {
            esmRel = dotExport;
          } else if (dotExport && typeof dotExport === "object") {
            const imp = (dotExport as Record<string, unknown>).import;
            if (typeof imp === "string") esmRel = imp;
          }
          if (!esmRel && typeof pkg.module === "string") {
            esmRel = pkg.module;
          }
          if (esmRel) {
            const candidate = resolve(cur, esmRel);
            if (existsSync(candidate)) {
              return { entry: safeRealpath(candidate), root: safeRealpath(cur) };
            }
          }
          return { entry: safeRealpath(resolved), root: safeRealpath(cur) };
        }
      } catch {
        // continue walking upward
      }
    }
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }

  return { entry: safeRealpath(resolved), root: safeRealpath(dirname(resolved)) };
};

const resolvePreferredPackage = (pkgName: string, projectDir: string): ResolvedPkg => {
  const fromProject = resolvePackageEsm(pkgName, projectDir);
  if (fromProject) return fromProject;
  const fromReview = resolvePackageEsm(pkgName, reviewDir);
  if (fromReview) return fromReview;
  throw new Error(`could not resolve ${pkgName} from ${projectDir} or ${reviewDir}`);
};

const createReviewPlugin = (
  projectSrc: string,
  threePkg: ResolvedPkg,
  sparkPkg: ResolvedPkg,
): Plugin => ({
  name: "splat-review-resolve",
  setup(build) {
    const optNamespace = "splat-review-optional";

    build.onResolve({ filter: /^three$/ }, () => ({ path: threePkg.entry }));
    build.onResolve({ filter: /^three\/addons\/(.+)$/ }, (args) => {
      const sub = args.path.slice("three/addons/".length);
      return { path: safeRealpath(resolve(threePkg.root, "examples", "jsm", sub)) };
    });
    build.onResolve({ filter: /^three\/examples\/jsm\/(.+)$/ }, (args) => {
      const sub = args.path.slice("three/examples/jsm/".length);
      return { path: safeRealpath(resolve(threePkg.root, "examples", "jsm", sub)) };
    });
    build.onResolve({ filter: /^@sparkjsdev\/spark$/ }, () => ({ path: sparkPkg.entry }));

    build.onResolve({ filter: /^@project\/(gfxItems|gfx|fxlib)\.ts$/ }, (args) => {
      const rel = args.path.slice("@project/".length);
      const target = resolve(projectSrc, rel);
      if (existsSync(target)) {
        return { path: target };
      }
      return { path: args.path, namespace: optNamespace };
    });

    build.onResolve({ filter: /^@project\/(.+)$/ }, (args) => {
      const rel = args.path.slice("@project/".length);
      const target = resolve(projectSrc, rel);
      if (existsSync(target)) {
        return { path: target };
      }
      if (rel === "phone.ts") {
        const fallback = resolve(coreSrcDir, "phone.ts");
        if (existsSync(fallback)) return { path: fallback };
      }
      return { path: target };
    });

    build.onLoad({ filter: /.*/, namespace: optNamespace }, (args) => {
      if (args.path === "@project/gfxItems.ts") {
        return { contents: "export const GFX = { items: [] };\n", loader: "js" };
      }
      if (args.path === "@project/fxlib.ts") {
        return { contents: "export const createSkyQuad = undefined;\n", loader: "js" };
      }
      return {
        contents: "export const buildGfx = async () => ({ update() {}, setVisible() {}, objects: [] });\n",
        loader: "js",
      };
    });
  },
});

export const createPageBuild = async (projectDir: string): Promise<PageBuild> => {
  const root = resolve(projectDir);
  const projectSrc = resolve(root, "src");
  const threePkg = resolvePreferredPackage("three", root);
  const sparkPkg = resolvePreferredPackage("@sparkjsdev/spark", root);

  const ctx = await context({
    entryPoints: [entryFile],
    bundle: true,
    format: "iife",
    target: "es2022",
    write: false,
    logLevel: "silent",
    plugins: [createReviewPlugin(projectSrc, threePkg, sparkPkg)],
  });

  return {
    rebuild: async (): Promise<{ hash: string; js: Uint8Array }> => {
      const res = await ctx.rebuild();
      const out = res.outputFiles?.[0];
      if (!out) {
        throw new Error("esbuild produced no output for page bundle");
      }
      const js = new Uint8Array(out.contents);
      const hash = createHash("sha256").update(js).digest("hex");
      return { hash, js };
    },
    dispose: async (): Promise<void> => {
      await ctx.dispose();
    },
  };
};
