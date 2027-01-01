// Read the starter's declarations and default expressions without loading a scene or a renderer.
import { resolve } from "node:path";
import ts from "typescript";
import { PATTERN_RAMP, MORPH_DEFAULTS } from "../../core/src/morphlab/defaults.ts";
import brand from "../../core/src/brand.json" with { type: "json" };
import { designsOf } from "../../core/src/gfxDesign.ts";
import "../../core/src/kinds/designs.ts";
import { WIND_DEFAULT } from "../../core/src/kinds/dressing.ts";
import { FESTOON, FESTOON_SAG } from "../../core/src/kinds/festoonPlan.ts";
import { LANTERN } from "../../core/src/kinds/lanternPlan.ts";

export type Field = { name: string; type: string; default: string };
export type Group = "Effects" | "Graphics" | "Portals" | "Movement" | "Backgrounds";
type Defaults = Record<string, string>;

function visit(node: ts.Node, fn: (n: ts.Node) => void) {
  fn(node);
  ts.forEachChild(node, child => visit(child, fn));
}

const printer = ts.createPrinter({ removeComments: true });
function expression(node: ts.Node) {
  return printer.printNode(ts.EmitHint.Unspecified, node, node.getSourceFile()).replace(/\s+/g, " ").trim();
}

// Read the right side of 'field ?? default' within the resolver for this kind.
function fallbacks(node: ts.Node): Defaults {
  const values: Defaults = {};
  visit(node, n => {
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
      const key = n.left.getText();
      if (/^(it|c|p)\.\w+$/.test(key)) {
        values[key.replace(/^p\./, "pick.").replace(/^(it|c)\./, "")] =
          expression(n.right).replace(/\b(it|c)\./g, "").replace(/\bp\./g, "pick.");
      }
    }
    // rgb(label, suppliedValue, fallback) also resolves the two scan colors.
    if (ts.isCallExpression(n) && n.expression.getText() === "rgb" && ts.isStringLiteral(n.arguments[0])) {
      values[n.arguments[0].text] = expression(n.arguments[2]).replace(/^p\./, "pick.");
    }
  });
  return values;
}

export function readSchema(): Record<Group, Map<string, Field[]>> {
  const dir = resolve(import.meta.dirname, "../../core/src");
  const files = ["room", "blocking", "motion", "fxState", "gfxPlan", "gfx", "gfxItems", "gfxTicker",
    "gfxDesign", "kinds/route", "kinds/paint", "kinds/arrow", "kinds/label", "places", "track"];
  const program = ts.createProgram(files.map(f => resolve(dir, f + ".ts")), {
    types: [], noResolve: true, noLib: true, strictNullChecks: true, target: ts.ScriptTarget.Latest,
  });
  const checker = program.getTypeChecker();
  const source = (file: string) => program.getSourceFile(resolve(dir, file + ".ts"))!;
  function alias(file: string, name: string) {
    const node = source(file).statements.find(s => ts.isTypeAliasDeclaration(s) && s.name.text === name);
    if (!node) throw new Error(`Missing ${file}.${name}`);
    return checker.getTypeAtLocation(node);
  }
  function variable(file: string, name: string) {
    for (const s of source(file).statements) {
      if (!ts.isVariableStatement(s)) continue;
      const decl = s.declarationList.declarations.find(d => d.name.getText() === name);
      if (decl?.initializer) return decl;
    }
    throw new Error(`Missing ${file}.${name}`);
  }
  function starter(name: string): Field {
    const decl = variable("blocking", name);
    return { name, type: decl.type?.getText() ?? checker.typeToString(checker.getBaseTypeOfLiteralType(checker.getTypeAtLocation(decl))), default: expression(decl.initializer!) };
  }
  function objectDefaults(node: ts.Expression, prefix = ""): Defaults {
    const values: Defaults = {};
    if (ts.isObjectLiteralExpression(node)) {
      for (const p of node.properties) {
        if (!ts.isPropertyAssignment(p)) continue;
        const key = prefix + p.name.getText();
        values[key] = expression(p.initializer);
        Object.assign(values, objectDefaults(p.initializer, key + "."));
      }
    }
    return values;
  }
  function fields(type: ts.Type, defaults: Defaults = {}, prefix = "", expand: string[] = []): Field[] {
    return type.getProperties().flatMap(sym => {
      const d = sym.valueDeclaration;
      if (!d || !ts.isPropertySignature(d) || !d.type) throw new Error(`Missing declaration for ${sym.name}`);
      const name = prefix + sym.name;
      if (expand.includes(name)) {
        return fields(checker.getTypeFromTypeNode(d.type), defaults, name + ".", expand);
      }
      const typeText = expression(d.type);
      return [{ name, type: typeText, default: defaults[name] ?? (d.questionToken ? "Omitted" : "Required") }];
    });
  }
  const variants = (file: string, type: string) => {
    const union = alias(file, type);
    if (!union.isUnion()) throw new Error(`${type} needs a union`);
    return union.types;
  };
  const kindOf = (type: ts.Type) => {
    const d = type.getProperty("kind")?.valueDeclaration;
    if (!d || !ts.isPropertySignature(d) || !d.type || !ts.isLiteralTypeNode(d.type) || !ts.isStringLiteral(d.type.literal)) {
      throw new Error("Expected a literal kind");
    }
    return d.type.literal.text;
  };
  const configFields = (file: string, typeFile: string, type: string, name: string, expand: string[] = []) =>
    fields(alias(typeFile, type), objectDefaults(variable(file, name).initializer!, name + "."), name + ".", expand);

  const effects = new Map<string, Field[]>();
  // fxItemGlows in core/src/fxMath.ts requires a pick or stars for night.
  const glowingKinds = new Set(["dissolve", "scan", "unroll", "night"]);
  const glowFields = configFields("blocking", "room", "FxLook", "FX_LOOK");
  const fxDefaults = new Map<string, Defaults>();
  const sharedFx = fallbacks(source("fxState"));
  visit(source("fxState"), n => {
    if (ts.isCaseClause(n) && ts.isStringLiteral(n.expression)) fxDefaults.set(n.expression.text, fallbacks(n));
  });
  for (const type of variants("room", "FxCue")) {
    const kind = kindOf(type);
    const values: Defaults = { ...fxDefaults.get(kind), place: sharedFx.place };
    if (kind === "pattern") Object.assign(values, { ramp: String(PATTERN_RAMP), settings: "Morph Lab defaults" });
    if (kind === "morph") Object.assign(values, { radius: String(MORPH_DEFAULTS.radius),
      softness: String(MORPH_DEFAULTS.softness), style: MORPH_DEFAULTS.style });
    if (kind === "scan") values.colors = `[${values["colors[0]"]}, ${values["colors[1]"]}]`;
    const list = fields(type, values).filter(field => field.name !== "look");
    if (kind === "night") {
      for (const key of ["pick", "stars", "sky"]) {
        const d = type.getProperty(key)!.valueDeclaration as ts.PropertySignature;
        // A typed pick requires its seed color even though the low-level RGB reader has a fallback.
        if (key === "pick") delete values["pick.rgb"];
        // A fitted look sets sky.dayFlat. It is not a control.
        list.push(...fields(checker.getTypeFromTypeNode(d.type!), values, key + ".").filter(f => f.name !== "sky.dayFlat"));
      }
    }
    if (glowingKinds.has(kind)) list.push(...glowFields);
    effects.set(kind, list);
  }
  const graphics = new Map<string, Field[]>();
  const gfxDefaults: Defaults = Object.assign({}, ...["gfxPlan", "gfx", "gfxTicker"].map(f => fallbacks(source(f))));
  if (/\bH\b/.test(gfxDefaults.plate)) gfxDefaults.plate += " (H = top - ground)";
  const colors: Record<string, string> = brand.colors;
  const gfxConfig = configFields("gfxItems", "gfxPlan", "GfxConfig", "GFX", ["GFX.light", "GFX.fonts", "GFX.colors"])
    .filter(f => f.name !== "GFX.items")
    .map(field => {
      const match = /^BRAND\.colors\.(\w+)$/.exec(field.default);
      return match && colors[match[1]]
        ? { ...field, default: `${colors[match[1]]} (${field.default})` }
        : field;
    });
  // Set dressing's defaults are tables by design (kinds/festoonPlan.ts, lanternPlan.ts), read as they are.
  const byDesign = (table: Record<string, object>, key: string) => Object.values(table).map(d => (d as Record<string, number>)[key])
    .join(", ").replace(/, ([^,]*)$/, " or $1") + " by design";
  const wind = String(WIND_DEFAULT), warm = "Warm white by design";
  const dressingDefaults: Record<string, Defaults> = {
    festoon: { sag: `${100 * FESTOON_SAG.share} % of the run, at least ${FESTOON_SAG.start}`, every: byDesign(FESTOON, "every"), on: "As the cable draws out", wind, color: warm, walls: "None (eye bolts)",
      nightDownReach: "1.5 m, or 3.2 m for shaded bulbs" },
    lantern: { drop: byDesign(LANTERN, "drop"), size: byDesign(LANTERN, "size"), on: "Once it is in place", wind, color: warm,
      nightDownReach: "3 m at standard size, scaled with height up to 6 m" },
  };
  for (const type of variants("gfxPlan", "GfxItem")) {
    const kind = kindOf(type);
    const values = { ...gfxDefaults, design: designsOf(kind)[0]?.id ?? "Omitted" };
    if (["route", "paint", "arrow", "label"].includes(kind)) Object.assign(values, fallbacks(source("kinds/" + kind)));
    const itemFields = fields(type, values);
    for (const field of itemFields) {
      if (!(type.getProperty(field.name)!.flags & ts.SymbolFlags.Optional)) field.default = "Required";
    }
    // The two route declarations describe alternative height sources on one Library entry.
    if (kind === "route") for (const field of itemFields) {
      if (field.name === "ground") Object.assign(field, { type: "PaintGround", default: "Omitted" });
      if (field.name === "h" || field.name === "step") field.default = "Required without ground";
    }
    for (const field of itemFields) if (dressingDefaults[kind]?.[field.name]) field.default = dressingDefaults[kind][field.name];
    // A board, a screen and a lantern have one declaration for each mount: one Library entry lists the fields of both.
    if (kind === "board" || kind === "screen" || kind === "lantern") {
      for (const field of itemFields) {
        if (field.name === "cols") field.default = "56, 20 or 64 by design";
        if (field.name === "rows") field.default = "14, a row for each line, or 32 by design";
        if (kind === "board" && field.name === "scale") field.default = "1 (a note grows it to read)";
        if (kind === "screen" && field.name === "w") field.default = "Required (a note gives 1.6)";
        if (kind === "screen" && field.name === "h") field.default = "w times the clip's aspect";
        if (kind === "screen" && field.name === "loop") field.default = "false (the last frame holds)";
      }
      const first = graphics.get(kind);
      if (first) {
        for (const field of first.splice(0, first.length - gfxConfig.length)) {
          if (!itemFields.some(f => f.name === field.name)) itemFields.push(field);
        }
        for (const field of itemFields) {
          if (field.name === "mount") field.type = '"wall" | "hang"';
          if (field.name === "normal") field.default = 'Required with mount "wall"';
          if (field.name === "hangTo" || field.name === "faceToward") field.default = 'Required with mount "hang"';
        }
      }
    }
    graphics.set(kind, [...itemFields, ...gfxConfig]);
  }
  const portals = new Map([["portal", [
    ...fields(alias("places", "PortalJson"), {}, "scene."), ...fields(alias("room", "PortalKey")),
    ...configFields("blocking", "track", "PortalLook", "PORTAL_LOOK"),
  ]]]);
  const movement = new Map<string, Field[]>();
  const waypointDefaults: Defaults = {};
  visit(source("motion"), n => {
    if (!ts.isBinaryExpression(n) || n.operatorToken.kind !== ts.SyntaxKind.QuestionQuestionToken) return;
    if (n.left.getText() === "PATH[k].speed") waypointDefaults["PATH[].speed"] = expression(n.right);
    if (n.left.getText() === "p.dwell") waypointDefaults["PATH[].dwell"] = expression(n.right);
  });
  for (const variant of variants("room", "Move")) {
    if (!variant.isStringLiteral()) throw new Error("Unknown movement type");
    const glide = variant.value === "glide";
    const defaults = { ...waypointDefaults };
    if (!glide) delete defaults["PATH[].dwell"];
    const wp = fields(alias("room", "WP"), defaults, "PATH[].")
      .filter(f => !glide || f.name !== "PATH[].speed");
    movement.set(variant.value, [starter("MOVE"), ...wp, ...(glide ? configFields("blocking", "room", "Glide", "GLIDE") : [starter("BASE_SPEED")])]);
  }
  const backgrounds = new Map<string, Field[]>();
  const bg = variable("blocking", "BACKGROUND");
  // Follow the nullable authoring declaration as well as the object variants.
  if (bg.type && ts.isUnionTypeNode(bg.type) && bg.type.types.some(t => t.getText() === "null")) backgrounds.set("black", [starter("BACKGROUND")]);
  for (const type of variants("room", "Background")) {
    const kind = type.getProperties()[0].name;
    backgrounds.set(kind, [starter("BACKGROUND"), ...fields(type, {}, "", ["sky"])]);
  }
  return { Effects: effects, Graphics: graphics, Portals: portals, Movement: movement, Backgrounds: backgrounds };
}
