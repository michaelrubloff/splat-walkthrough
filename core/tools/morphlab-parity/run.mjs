import { headlessChrome, launchChrome } from "./chrome.mjs";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({ options: {
  morphlab: { type: "string" }, backend: { type: "string", default: "webgpu" },
  out: { type: "string", default: "out/morphlab-parity" }, browser: { type: "string" },
  "self-test": { type: "boolean" }, check: { type: "boolean" },
} });
if (!["webgpu", "webgl2"].includes(args.backend)) throw Error("--backend must be webgpu or webgl2");
const selfTest = !!args["self-test"];
if (!selfTest && !args.morphlab) throw Error("pass --morphlab <clone> or --self-test");
const here = fileURLToPath(new URL(".", import.meta.url));
const repo = resolve(here, "../../..");
const dependencies = join(repo, "review/node_modules");
const read = path => readFileSync(path, "utf8");
const modules = new Map();
function moduleAt(url, path) {
  const source = read(path);
  modules.set(url, path.endsWith(".ts") ? stripTypeScriptTypes(source) : source);
}
for (const file of ["three.webgpu.js", "three.tsl.js", "three.core.js"]) {
  moduleAt("/vendor/" + file, join(dependencies, "three/build", file));
}
moduleAt("/vendor/radix.module.js", join(dependencies, "@sparkjsdev/radix/dist/radix.module.js"));
moduleAt("/core/tools/morphlab-parity/parity.ts", join(here, "parity.ts"));
for (const name of ["track", "camera-sim", "portalMath", "fxMath", "fx.tsl",
  ...["modes", "defaults", "uniforms", "masks.tsl", "patterns.tsl"].map(n => "morphlab/" + n)]) {
  moduleAt("/core/src/" + name + ".ts", join(repo, "core/src", name + ".ts"));
}

// Extract the actual dyno strings. Its type declarations supply the raw shader's uniform types.
function extract(path) {
  const source = read(path);
  const globals = source.match(/globals:\s*\(\)\s*=>\s*\[\s*dyno\.unindent\(\x60([^\x60]+)\x60\)/)?.[1];
  const body = source.match(/statements:[^\x60]+dyno\.unindentLines\(\x60([^\x60]+)\x60\)/)?.[1];
  const types = source.match(/inTypes:\s*\{([^}]+)\},\s*outTypes:\s*\{\s*gsplat/)?.[1];
  if (!globals || !body || !types) throw Error("cannot locate dyno globals, statements or inputs in " + path);
  const uniforms = Object.fromEntries([...types.matchAll(/(\w+):\s*"(int|float|vec[234])"/g)].map(m => [m[1], m[2]]));
  const statements = body.replace(/\$\{(inputs|outputs)\.(\w+)\}/g, (_, scope, name) => {
    if (name === "gsplat") return scope === "inputs" ? "src" : "dst";
    if (scope !== "inputs" || !uniforms[name]) throw Error("unknown dyno input " + name);
    return "u_" + name;
  });
  if ((globals + statements).includes("${")) throw Error("unresolved GLSL interpolation in " + path);
  return { globals, statements, uniforms };
}

const inputs = { requested: args.backend, selfTest };
if (!selfTest) {
  const src = resolve(args.morphlab, "src");
  inputs.pattern = extract(join(src, "splatEffects/twistSplatModifier.ts"));
  inputs.mask = extract(join(src, "morphEffects/morphMaskModifier.ts"));
  moduleAt("/layout.ts", join(src, "splatEffects/volumetricKaleidoscopeLayout.ts"));
}
if (args.check) {
  const review = new URL("../../../review/package.json", import.meta.url).href;
  const hook = registerHooks({ resolve(specifier, context, next) {
    return next(specifier, /^(three(\/|$)|@sparkjsdev\/radix)/.test(specifier) ? { ...context, parentURL: review } : context);
  } });
  const { allModesPass } = await import("./parity.ts");
  const { shaderBuilder } = await import("../../test/shaderBuilder.mts");
  for (const language of ["GLSL", "WGSL"]) {
    const quad = allModesPass();
    const source = shaderBuilder(language)(quad.material.fragmentNode);
    const functions = [...source.matchAll(/^\s*(?:fn|float|vec[234]) (ml\w+)\s*\(/gm)].map(m => m[1]);
    if (!functions.includes("mlTwistPlane") || !functions.includes("mlSphereMask") ||
      new Set(functions).size !== functions.length) throw Error(language + ": missing or colliding shader functions");
    console.log(language, "all-mode fragment:", Buffer.byteLength(source), "bytes");
    quad.material.dispose();
  }
  hook.deregister();
  console.log("Browser modules ready:", modules.size, selfTest ? "(self-test)" :
    "(original pattern and mask GLSL extracted, volumetric layout loaded)");
  process.exit(0);
}

const browser = headlessChrome(args.browser);
const endpoint = "/" + randomUUID();
const html = read(join(here, "index.html"));
const config = JSON.stringify(inputs);
const { promise, resolve: done, reject: fail } = Promise.withResolvers();
const server = createServer(async (req, res) => {
  try {
    if (req.method === "POST" && req.url === endpoint + "/result") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const result = JSON.parse(body);
      res.end("ok");
      done(result);
      return;
    }
    const routes = { [endpoint]: ["text/html", html], [endpoint + "/inputs"]: ["application/json", config] };
    const [type, data] = routes[req.url] ?? ["text/javascript", modules.get(req.url)];
    res.writeHead(data === undefined ? 404 : 200, { "Content-Type": type });
    res.end(data);
  } catch (e) { res.writeHead(500).end(); fail(e); }
});
await new Promise((ok, bad) => server.once("error", bad).listen(0, "127.0.0.1", ok));
const { child, close } = launchChrome(browser, "http://127.0.0.1:" + server.address().port + endpoint);
child.once("error", fail);
child.once("exit", code => fail(Error("Chrome exited before returning parity: " + code)));
const timer = setTimeout(() => fail(Error("Chrome timed out after 30 minutes")), 30 * 60_000);
try {
  let result;
  try { result = await promise; } catch (e) { result = { passed: false, error: String(e) }; }
  mkdirSync(args.out, { recursive: true });
  const file = resolve(args.out, "parity.json");
  writeFileSync(file, JSON.stringify({ backend: args.backend, selfTest, allModesBuild: false, ...result }, null, 2) + "\n");
  console.log(file, result.passed ? "PASS" : "FAIL");
  if (!result.passed) process.exitCode = 1;
} finally {
  clearTimeout(timer);
  await close();
  server.closeAllConnections();
  server.close();
}
