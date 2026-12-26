/**
 * Run the text of an effect shader on the CPU, one row at a time ([save-splat]).
 *
 * three's GLSL builder prints the same node graph the picture is drawn with. This turns that text into plain
 * JavaScript with every float held to 32 bits, so an effect has one formula and not a second copy to keep in step.
 * It takes only what that builder writes. Anything else throws and names the token, so a change in three fails a test
 * instead of changing a saved file.
 *
 * The JavaScript is made of this file's own prefixed names, numbers it has parsed and fixed text. Values go in through
 * `set`, as numbers.
 */
export type Kernel = {
  /** A uniform that is not a per-row input: a number, true or false, or the numbers of a vector. */
  set(name: string, value: number | boolean | readonly number[]): void;
  /** `input` and `output` hold `inputs` and `outputs` packed in their given order, row after row. */
  run(input: Float32Array, output: Float32Array, count: number, firstRow: number): void;
  /** The names `set` takes: every uniform the shader reads that is not a per-row input. */
  uniforms: string[];
  /** The generated JavaScript, for reading when a test fails. */
  code: string;
};

type Val = { type: string; c: string[]; place?: string[] };
type Param = { type: string; out: boolean };
type Fn = { id: string; returns: string; params: Param[] };
type Token = { text: string; kind: "name" | "float" | "int" | "uint" | "op" | "end"; line: number };

const FAMILY: Record<string, string> = { float: "vec", int: "ivec", uint: "uvec", bool: "bvec" };
const BASE = new Map<string, { of: string; n: number }>();
for (const [of, name] of Object.entries(FAMILY)) {
  BASE.set(of, { of, n: 1 });
  for (const n of [2, 3, 4]) BASE.set(name + n, { of, n });
}
const MATRIX = new Map([["mat2", 2], ["mat3", 3], ["mat4", 4]]);
const vector = (of: string, n: number) => n === 1 ? of : FAMILY[of] + n;
const SWIZZLES = ["xyzw", "rgba", "stpq"];
const ATOM = /^-?[\w.]+$/;
const F = (x: string) => `F(${x})`;

// One float in, one float out. The two-argument forms and those that join components are in `builtin`.
const EACH = new Map<string, (x: string) => string>(Object.entries({
  sin: x => F(`Math.sin(${x})`), cos: x => F(`Math.cos(${x})`), tan: x => F(`Math.tan(${x})`),
  asin: x => F(`Math.asin(${x})`), acos: x => F(`Math.acos(${x})`), atan: x => F(`Math.atan(${x})`),
  sinh: x => F(`Math.sinh(${x})`), cosh: x => F(`Math.cosh(${x})`), tanh: x => F(`Math.tanh(${x})`),
  exp: x => F(`Math.exp(${x})`), log: x => F(`Math.log(${x})`), exp2: x => F(`Math.pow(2, ${x})`), log2: x => F(`Math.log2(${x})`),
  sqrt: x => F(`Math.sqrt(${x})`), inversesqrt: x => F(`1 / ${F(`Math.sqrt(${x})`)}`),
  floor: x => `Math.floor(${x})`, ceil: x => `Math.ceil(${x})`, trunc: x => `Math.trunc(${x})`,
  fract: x => F(`${x} - Math.floor(${x})`), radians: x => F(`${x} * ${Math.fround(Math.PI / 180)}`),
} satisfies Record<string, (x: string) => string>));

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  const next = /[ \t\r]+|(\n)|\/\/[^\n]*|(\/\*[\s\S]*?\*\/)|(#[^\n]*)|(0[xX][0-9a-fA-F]+[uU]?|(?:\d+\.\d*|\.\d+|\d+(?=[eE]))(?:[eE][+-]?\d+)?[fF]?|\d+[uU]?)|([A-Za-z_]\w*)|(\+\+|--|&&|\|\||\^\^|<<=|>>=|<<|>>|[<>=!+\-*/%&|^]=|[-+*/%<>=!&|^~?:;,.(){}[\]])/y;
  let line = 1;
  while (next.lastIndex < source.length) {
    const at = next.lastIndex;
    const m = next.exec(source);
    if (!m) throw new Error(`glslCpu: line ${line}: unexpected character ${JSON.stringify(source[at])}`);
    const [text, newline, comment, directive, number, name, op] = m;
    if (newline) line++;
    else if (comment) line += comment.split("\n").length - 1;
    else if (directive) {
      if (!/^#version 300 es\s*$/.test(directive)) throw new Error(`glslCpu: line ${line}: unsupported directive ${directive.split(/\s/)[0]}`);
    } else if (number) tokens.push({ text, line, kind: /^0[xX]/.test(text) || !/[.eEfF]/.test(text) ? /[uU]$/.test(text) ? "uint" : "int" : "float" });
    else if (name) tokens.push({ text, line, kind: "name" });
    else if (op) tokens.push({ text, line, kind: "op" });
  }
  tokens.push({ text: "the end of the shader", kind: "end", line });
  return tokens;
}

export function compileGlsl(source: string, io: { inputs: string[]; outputs: string[]; row?: string }): Kernel {
  const tokens = tokenize(source);
  let at = 0, made = 0, lines: string[] = [];
  const structs = new Map<string, { name: string; type: string }[]>();
  const functions = new Map<string, Fn[]>();
  const uniforms = new Map<string, { type: string; c: string[] }>();
  const scopes: Map<string, { type: string; c: string[]; fixed: boolean }>[] = [new Map()];
  let inside: Fn | undefined, returnOut: string[] = [], hasReturn = false, loops = 0;
  const globals: string[] = [], bodies: string[] = [];
  let mainBody: string[] | undefined;

  const peek = (ahead = 0) => tokens[Math.min(at + ahead, tokens.length - 1)];
  const fail = (why: string, token = peek()): never => { throw new Error(`glslCpu: line ${token.line}: ${why}`); };
  const is = (text: string) => peek().text === text && peek().kind !== "end";
  const accept = (text: string) => is(text) && !!++at;
  const expect = (text: string) => { if (!accept(text)) fail(`expected ${text}, got ${peek().text}`); };
  const name = () => {
    const token = peek();
    if (token.kind !== "name") fail(`expected a name, got ${token.text}`);
    at++;
    return token.text;
  };
  const isType = (text: string) => BASE.has(text) || MATRIX.has(text) || structs.has(text);
  function typeName(): string {
    const token = peek(), text = name();
    if (!isType(text)) fail(`unsupported type ${text}`, token);
    if (is("[")) fail("unsupported array");
    return text;
  }
  /** The scalar types a value of `type` is made of. */
  function parts(type: string): string[] {
    const base = BASE.get(type);
    if (base) return Array(base.n).fill(base.of);
    const n = MATRIX.get(type);
    if (n) return Array(n * n).fill("float");
    return structs.get(type)!.flatMap(f => parts(f.type));
  }
  const zero = (of: string) => of === "bool" ? "false" : "0";
  const fresh = (text: string, type: string) => {
    const id = `v${++made}_${text}`;
    const of = parts(type);
    return of.map((_, i) => of.length === 1 ? id : `${id}_${i}`);
  };
  const temp = (code: string) => {
    if (ATOM.test(code)) return code;
    const id = `t${++made}`;
    lines.push(`const ${id} = ${code};`);
    return id;
  };
  const held = (v: Val): Val => ({ type: v.type, c: v.c.map(temp) });
  /** Statements written while `work` runs, apart from the ones around it. */
  function capture<T>(work: () => T): [T, string[]] {
    const outer = lines;
    lines = [];
    try {
      const result = work();
      return [result, lines];
    } finally { lines = outer; }
  }
  function lookup(token: Token): Val {
    for (let i = scopes.length - 1; i >= 0; i--) {
      const found = scopes[i].get(token.text);
      if (!found) continue;
      if (i === 0 && inside && inside.id !== "main") fail(`a function reads the global ${token.text}`, token);
      return { type: found.type, c: found.c, ...(!found.fixed && { place: found.c }) };
    }
    const uniform = uniforms.get(token.text);
    if (uniform) return { type: uniform.type, c: uniform.c };
    return fail(`unknown name ${token.text}`, token);
  }

  function binary(op: string, a: Val, b: Val, token: Token): Val {
    const wrong = () => fail(`unsupported ${a.type} ${op} ${b.type}`, token);
    if (op === "==" || op === "!=") {
      if (a.type !== b.type) wrong();
      const same = a.c.map((x, i) => `${x} === ${b.c[i]}`).join(" && ");
      return { type: "bool", c: [op === "==" ? `(${same})` : `!(${same})`] };
    }
    if (op === "&&" || op === "||" || op === "^^") {
      if (a.type !== "bool" || b.type !== "bool") wrong();
      return { type: "bool", c: [`(${a.c[0]} ${op === "^^" ? "!==" : op} ${b.c[0]})`] };
    }
    const A = BASE.get(a.type), B = BASE.get(b.type), ma = MATRIX.get(a.type), mb = MATRIX.get(b.type);
    if ("<> <= >=".split(" ").includes(op) || op === "<" || op === ">") {
      if (!A || a.type !== b.type || A.n !== 1 || A.of === "bool") wrong();
      return { type: "bool", c: [`(${a.c[0]} ${op} ${b.c[0]})`] };
    }
    if (op === "*" && (ma || mb) && (ma || A?.n !== 1) && (mb || B?.n !== 1)) {
      // Linear algebra, column by column.
      const n = (ma ?? mb)!;
      const x = held(a), y = held(b);
      const sum = (terms: string[]) => terms.reduce((s, t) => s ? F(`${s} + ${t}`) : t, "");
      const dot = (row: (k: number) => string, col: (k: number) => string) =>
        sum(Array.from({ length: n }, (_, k) => F(`${row(k)} * ${col(k)}`)));
      if (ma && mb) {
        if (ma !== mb) wrong();
        return { type: a.type, c: x.c.map((_, i) => dot(k => x.c[k * n + i % n], k => y.c[Math.floor(i / n) * n + k])) };
      }
      if (ma) {
        if (B?.of !== "float" || B.n !== n) wrong();
        return { type: b.type, c: y.c.map((_, i) => dot(k => x.c[k * n + i], k => y.c[k])) };
      }
      if (A?.of !== "float" || A.n !== n) wrong();
      return { type: a.type, c: x.c.map((_, i) => dot(k => x.c[k], k => y.c[i * n + k])) };
    }
    const of = ma ? "float" : A?.of, other = mb ? "float" : B?.of;
    if (!of || of !== other || of === "bool") return wrong();
    const n = Math.max(a.c.length, b.c.length);
    if (a.c.length !== n && a.c.length !== 1 || b.c.length !== n && b.c.length !== 1) wrong();
    const shape = a.c.length === n ? a.type : b.type;
    if (a.c.length === n && b.c.length === n && a.type !== b.type) wrong();
    const x = a.c.length < n ? held(a) : a, y = b.c.length < n ? held(b) : b;
    const each = (i: number) => {
      const l = x.c[x.c.length === 1 ? 0 : i], r = y.c[y.c.length === 1 ? 0 : i];
      if (of === "float") return "+-*/".includes(op) ? F(`${l} ${op} ${r}`) : wrong();
      const wrap = of === "uint" ? ">>> 0" : "| 0";
      if (op === "*") return `(Math.imul(${l}, ${r}) ${wrap})`;
      if (op === ">>") return of === "uint" ? `(${l} >>> ${r})` : `(${l} >> ${r})`;
      return ["+", "-", "/", "%", "<<", "&", "|", "^"].includes(op) ? `((${l} ${op} ${r}) ${wrap})` : wrong();
    };
    return { type: shape, c: Array.from({ length: n }, (_, i) => each(i)) };
  }

  function construct(type: string, args: Val[], token: Token): Val {
    const fields = structs.get(type);
    if (fields) {
      if (args.length !== fields.length || args.some((a, i) => a.type !== fields[i].type)) fail(`wrong fields for ${type}`, token);
      return { type, c: args.flatMap(a => a.c) };
    }
    const size = parts(type).length, matrix = MATRIX.get(type), to = matrix ? "float" : BASE.get(type)!.of;
    if (!args.length || args.some(a => !BASE.has(a.type) && !(MATRIX.has(a.type) && args.length === 1 && a.type === type))) {
      fail(`unsupported arguments for ${type}`, token);
    }
    const flat = args.flatMap(a => {
      const from = parts(a.type)[0];
      return a.c.map(x => {
        if (from === to) return x;
        if (to === "bool") return `(${x} !== 0)`;
        if (from === "bool") return `(${x} ? 1 : 0)`;
        if (to === "float") return F(x);
        return to === "uint" ? `(${x} >>> 0)` : `(${x} | 0)`; // both drop the fraction
      });
    });
    if (flat.length === 1 && size > 1) {
      const x = temp(flat[0]);
      return { type, c: Array.from({ length: size }, (_, i) => matrix && i % (matrix + 1) ? "0" : x) };
    }
    if (flat.length !== size && !(args.length === 1 && flat.length > size)) fail(`${type} needs ${size} values, got ${flat.length}`, token);
    return { type, c: flat.slice(0, size) };
  }

  function builtin(fn: string, args: Val[], token: Token): Val | undefined {
    const bases = args.map(a => BASE.get(a.type));
    const wrong = () => fail(`unsupported ${fn}(${args.map(a => a.type).join(", ")})`, token);
    const need = (count: number) => { if (args.length !== count || bases.some(b => b?.of !== "float")) wrong(); };
    const wide = Math.max(...bases.map(b => b?.n ?? 0));
    /** Component by component; an argument may be one float for all of them. */
    const map = (count: number, each: (...x: string[]) => string): Val => {
      need(count);
      const v = args.map(held);
      if (v.some(a => a.c.length !== wide && a.c.length !== 1)) wrong();
      return { type: vector("float", wide), c: Array.from({ length: wide }, (_, i) => each(...v.map(a => a.c[a.c.length === 1 ? 0 : i]))) };
    };
    const dot = (a: Val, b: Val) => a.c.map((x, i) => F(`${x} * ${b.c[i]}`)).reduce((s, t) => F(`${s} + ${t}`));
    const pair = () => {
      need(2);
      if (args[0].type !== args[1].type) wrong();
      return args.map(held);
    };
    const one = EACH.get(fn);
    if (one && args.length === 1) return map(1, one);
    switch (fn) {
      case "abs": case "sign": {
        if (args.length !== 1 || !bases[0] || !["float", "int"].includes(bases[0].of)) wrong();
        return { type: args[0].type, c: args[0].c.map(x => `Math.${fn}(${x})`) };
      }
      case "min": case "max": {
        if (args.length === 2 && args[0].type === args[1].type && ["int", "uint"].includes(bases[0]?.of ?? "")) {
          return { type: args[0].type, c: args[0].c.map((x, i) => `Math.${fn}(${x}, ${args[1].c[i]})`) };
        }
        return map(2, (a, b) => `Math.${fn}(${a}, ${b})`);
      }
      case "clamp": return map(3, (x, a, b) => `Math.min(Math.max(${x}, ${a}), ${b})`);
      case "atan": return map(2, (y, x) => F(`Math.atan2(${y}, ${x})`));
      case "pow": return map(2, (a, b) => F(`Math.pow(${a}, ${b})`));
      case "mod": return map(2, (a, b) => F(`${a} - ${F(`${b} * Math.floor(${F(`${a} / ${b}`)})`)}`));
      case "step": return map(2, (edge, x) => `(${x} < ${edge} ? 0 : 1)`);
      case "mix": return map(3, (a, b, k) => F(`${F(`${a} * ${F(`1 - ${k}`)}`)} + ${F(`${b} * ${k}`)}`));
      case "smoothstep": return map(3, (a, b, x) => {
        const k = temp(`Math.min(Math.max(${F(`${F(`${x} - ${a}`)} / ${F(`${b} - ${a}`)}`)}, 0), 1)`);
        return F(`${F(`${k} * ${k}`)} * ${F(`3 - ${F(`2 * ${k}`)}`)}`);
      });
      case "dot": { const [a, b] = pair(); return { type: "float", c: [dot(a, b)] }; }
      case "length": { need(1); const v = held(args[0]); return { type: "float", c: [F(`Math.sqrt(${dot(v, v)})`)] }; }
      case "distance": {
        const [a, b] = pair();
        const v = held(binary("-", a, b, token));
        return { type: "float", c: [F(`Math.sqrt(${dot(v, v)})`)] };
      }
      case "normalize": {
        need(1);
        const v = held(args[0]), n = temp(F(`Math.sqrt(${dot(v, v)})`));
        return { type: v.type, c: v.c.map(x => F(`${x} / ${n}`)) };
      }
      case "cross": {
        const [a, b] = pair();
        if (a.type !== "vec3") wrong();
        return { type: "vec3", c: [[1, 2], [2, 0], [0, 1]].map(([i, j]) => F(`${F(`${a.c[i]} * ${b.c[j]}`)} - ${F(`${b.c[i]} * ${a.c[j]}`)}`)) };
      }
    }
  }

  function call(token: Token): Val {
    const args: Val[] = [];
    expect("(");
    if (!accept(")")) {
      do args.push(ternary()); while (accept(","));
      expect(")");
    }
    const text = token.text;
    if (isType(text)) return construct(text, args, token);
    const fn = functions.get(text)?.find(f => f.params.length === args.length && f.params.every((p, i) => p.type === args[i].type));
    if (!fn) {
      if (functions.has(text)) fail(`no ${text}(${args.map(a => a.type).join(", ")})`, token);
      return builtin(text, args, token) ?? fail(`unsupported function ${text}`, token);
    }
    const line = `${fn.id}(${args.flatMap(a => a.c).join(", ")})`;
    const outs = args.filter((_, i) => fn.params[i].out);
    if (outs.length) {
      const places = outs.map(a => a.place ?? fail(`${text} needs a variable to write to`, token)).flat();
      lines.push(`${line};`, ...places.map((p, i) => `${p} = R[${i}];`));
      return { type: "void", c: [] };
    }
    if (fn.returns === "void") {
      lines.push(`${line};`);
      return { type: "void", c: [] };
    }
    const of = parts(fn.returns);
    if (of.length === 1) return { type: fn.returns, c: [temp(line)] };
    lines.push(`${line};`);
    return { type: fn.returns, c: of.map((x, i) => temp(x === "bool" ? `R[${i}] !== 0` : `R[${i}] * 1`)) };
  }

  function primary(): Val {
    const token = peek();
    if (accept("(")) {
      const v = ternary();
      expect(")");
      return v;
    }
    at++;
    if (token.kind === "float") {
      const x = Math.fround(Number(token.text.replace(/[fF]$/, "")));
      return Number.isFinite(x) ? { type: "float", c: [String(x)] } : fail(`number out of range ${token.text}`, token);
    }
    if (token.kind === "int" || token.kind === "uint") {
      const digits = token.text.replace(/[uU]$/, ""), x = Number(digits);
      if (x > 2 ** 32 - 1 || /^0\d/.test(digits)) fail(`unsupported number ${token.text}`, token);
      return { type: token.kind, c: [String(token.kind === "int" ? x | 0 : x)] };
    }
    if (token.kind !== "name") fail(`unexpected ${token.text}`, token);
    if (token.text === "true" || token.text === "false") return { type: "bool", c: [token.text] };
    return is("(") ? call(token) : lookup(token);
  }

  function postfix(): Val {
    let v = primary();
    while (is(".")) {
      at++;
      const token = peek(), field = name(), fields = structs.get(v.type), base = BASE.get(v.type);
      if (fields) {
        const k = fields.findIndex(f => f.name === field);
        if (k < 0) fail(`${v.type} has no ${field}`, token);
        const from = fields.slice(0, k).reduce((n, f) => n + parts(f.type).length, 0), to = from + parts(fields[k].type).length;
        v = { type: fields[k].type, c: v.c.slice(from, to), ...(v.place && { place: v.place.slice(from, to) }) };
        continue;
      }
      const set = SWIZZLES.find(s => [...field].every(ch => s.includes(ch)));
      const index = set && base ? [...field].map(ch => set.indexOf(ch)) : [];
      if (!base || base.n < 2 || !index.length || index.length > 4 || index.some(i => i >= base.n)) fail(`unsupported ${v.type}.${field}`, token);
      const place = v.place && new Set(index).size === index.length ? index.map(i => v.place![i]) : undefined;
      v = { type: vector(base!.of, index.length), c: index.map(i => v.c[i]), ...(place && { place }) };
    }
    if (is("[")) fail("unsupported [");
    return v;
  }

  function unary(): Val {
    const token = peek();
    if (token.kind !== "op" || !["-", "+", "!", "~"].includes(token.text)) return postfix();
    at++;
    const v = unary(), of = MATRIX.has(v.type) ? "float" : BASE.get(v.type)?.of;
    if (token.text === "!" && v.type === "bool") return { type: "bool", c: [`!${v.c[0]}`] };
    if (token.text === "+" && of && of !== "bool") return { type: v.type, c: v.c };
    const wrap = of === "uint" ? ">>> 0" : "| 0";
    if (token.text === "-" && of === "float") return { type: v.type, c: v.c.map(x => `(-${x.startsWith("-") ? `(${x})` : x})`) };
    if ((token.text === "-" || token.text === "~") && (of === "int" || of === "uint")) {
      return { type: v.type, c: v.c.map(x => `((${token.text}(${x})) ${wrap})`) };
    }
    return fail(`unsupported ${token.text}${v.type}`, token);
  }

  const LEVELS = [["||"], ["^^"], ["&&"], ["|"], ["^"], ["&"], ["==", "!="], ["<", ">", "<=", ">="], ["<<", ">>"], ["+", "-"], ["*", "/", "%"]];
  function operators(level = 0): Val {
    if (level === LEVELS.length) return unary();
    let a = operators(level + 1);
    while (peek().kind === "op" && LEVELS[level].includes(peek().text)) {
      const token = peek(), op = token.text;
      at++;
      const [b, extra] = capture(() => operators(level + 1));
      if (extra.length && (op === "&&" || op === "||")) {
        // The right side takes statements of its own: they run only when the left side asks for them.
        if (a.type !== "bool" || b.type !== "bool") fail(`unsupported ${a.type} ${op} ${b.type}`, token);
        const id = `t${++made}`;
        lines.push(`let ${id} = ${a.c[0]};`, `if (${op === "&&" ? id : `!${id}`}) {`, ...extra, `${id} = ${b.c[0]};`, "}");
        a = { type: "bool", c: [id] };
        continue;
      }
      lines.push(...extra);
      a = binary(op, a, b, token);
    }
    return a;
  }

  function ternary(): Val {
    const test = operators();
    const token = peek();
    if (!accept("?")) return test;
    if (test.type !== "bool") fail(`unsupported ${test.type} ?`, token);
    const [a, whenTrue] = capture(ternary);
    expect(":");
    const [b, whenFalse] = capture(ternary);
    if (a.type !== b.type || a.type === "void") fail(`unsupported ? ${a.type} : ${b.type}`, token);
    const ids = a.c.map(() => `t${++made}`);
    lines.push(`let ${ids.join(", ")};`, `if (${test.c[0]}) {`, ...whenTrue, ...ids.map((id, i) => `${id} = ${a.c[i]};`),
      "} else {", ...whenFalse, ...ids.map((id, i) => `${id} = ${b.c[i]};`), "}");
    return { type: a.type, c: ids };
  }

  function declare(type: string, text: string, token: Token, value?: Val, fixed = false) {
    const scope = scopes[scopes.length - 1];
    if (scope.has(text)) fail(`${text} is declared twice`, token);
    if (value && value.type !== type) fail(`cannot put ${value.type} in ${type} ${text}`, token);
    const c = fresh(text, type), of = parts(type);
    (scopes.length === 1 ? globals : lines).push(...c.map((id, i) => `let ${id} = ${value ? value.c[i] : zero(of[i])};`));
    scope.set(text, { type, c, fixed });
  }
  function declaration() {
    const fixed = accept("const");
    const type = typeName();
    do {
      const token = peek(), text = name();
      if (is("[")) fail("unsupported array");
      declare(type, text, token, accept("=") ? ternary() : undefined, fixed);
    } while (accept(","));
  }

  /** An assignment, a step or a call, without its semicolon. */
  function simple() {
    const token = peek(), target = postfix(), op = peek();
    if (accept("++") || accept("--")) {
      if (!target.place || !["int", "uint", "float"].includes(target.type)) fail(`cannot step ${token.text}`, token);
      const by: Val = { type: target.type, c: ["1"] };
      lines.push(`${target.place![0]} = ${binary(op.text[0], target, by, op).c[0]};`);
      return;
    }
    if (op.kind !== "op" || !/^(?:[-+*/%&|^]|<<|>>)?=$/.test(op.text)) {
      if (target.type !== "void") fail(`expected an assignment, got ${op.text}`, op);
      return;
    }
    at++;
    if (!target.place) fail(`cannot assign to ${token.text}`, token);
    let value = ternary();
    if (op.text !== "=") value = binary(op.text.slice(0, -1), target, value, op);
    if (value.type !== target.type) fail(`cannot put ${value.type} in ${target.type}`, op);
    // Every part of the right side is worked out before any part of the left is written (v.xz = v.zx).
    const written = new RegExp(`\\b(?:${target.place!.join("|")})\\b`);
    const c = value.c.length > 1 && value.c.some(x => written.test(x)) ? value.c.map(x => {
      const id = `t${++made}`;
      lines.push(`const ${id} = ${x};`);
      return id;
    }) : value.c;
    lines.push(...target.place!.map((p, i) => `${p} = ${c[i]};`));
  }

  function block() {
    scopes.push(new Map());
    if (accept("{")) while (!accept("}")) statement();
    else statement();
    scopes.pop();
  }

  function statement(): void {
    const token = peek();
    if (accept(";")) return;
    if (is("{")) {
      lines.push("{");
      block();
      lines.push("}");
      return;
    }
    if (accept("if")) {
      expect("(");
      const test = ternary();
      expect(")");
      if (test.type !== "bool") fail(`unsupported if (${test.type})`, token);
      lines.push(`if (${test.c[0]}) {`);
      block();
      if (accept("else")) {
        lines.push("} else {");
        block();
      }
      lines.push("}");
      return;
    }
    if (accept("for")) {
      expect("(");
      scopes.push(new Map());
      lines.push("{");
      if (!is("int") && !is("uint")) fail(`expected a counted for, got ${peek().text}`);
      const counter = peek(1).text;
      declaration();
      expect(";");
      const from = peek();
      const [test, before] = capture(ternary);
      expect(";");
      if (test.type !== "bool" || from.text !== counter) fail("expected a counted for", from);
      if (peek().text !== counter) fail("expected a counted for");
      const [, step] = capture(simple);
      expect(")");
      lines.push("for (;;) {", ...before, `if (!${test.c[0]}) break;`);
      loops++;
      block();
      loops--;
      lines.push(...step, "}", "}");
      scopes.pop();
      return;
    }
    if (accept("break")) {
      if (!loops) fail("break outside a loop", token);
      expect(";");
      lines.push("break;");
      return;
    }
    if (accept("return")) {
      hasReturn = true;
      const value = is(";") ? undefined : ternary();
      expect(";");
      if ((value?.type ?? "void") !== inside!.returns) fail(`${inside!.id} cannot return ${value?.type ?? "nothing"}`, token);
      if (inside!.id === "main") fail("unsupported return in main", token);
      leave(value);
      return;
    }
    if (peek().kind === "name" && (is("const") || (isType(peek().text) && peek(1).kind === "name"))) declaration();
    else simple();
    expect(";");
  }
  function leave(value?: Val) {
    if (value?.c.length === 1) lines.push(`return ${value.c[0]};`);
    else {
      const all = value ? held(value).c : returnOut;
      lines.push(...all.map((x, i) => `R[${i}] = ${x};`), "return;");
    }
  }

  function definition(returns: string, text: string, token: Token) {
    if (returns !== "void" && !isType(returns)) fail(`unsupported type ${returns}`, token);
    if (EACH.has(text) || isType(text)) fail(`${text} is already a name of the language`, token);
    const params: Param[] = [], names: { text: string; token: Token }[] = [];
    if (!accept(")")) {
      do {
        if (is("void") && peek(1).text === ")") { at++; break; }
        const out = is("inout") || is("out");
        if (out || is("in")) at++;
        const type = typeName(), t = peek();
        params.push({ type, out });
        names.push({ text: name(), token: t });
      } while (accept(","));
      expect(")");
    }
    if (params.some(p => p.out) && returns !== "void") fail(`${text} both returns and writes to an argument`, token);
    if (params.some(p => p.out && parts(p.type).includes("bool"))) fail(`${text} writes to a bool argument`, token);
    const main = text === "main";
    const fn: Fn = { id: main ? "main" : `f${++made}_${text}`, returns, params };
    const same = functions.get(text) ?? [];
    if (same.some(f => f.params.length === params.length && f.params.every((p, i) => p.type === params[i].type))) fail(`${text} is defined twice`, token);
    if (main && (params.length || returns !== "void" || mainBody)) fail("unsupported main", token);
    if (!main) functions.set(text, [...same, fn]);
    inside = fn;
    hasReturn = false;
    scopes.push(new Map());
    const signature = names.map((n, i) => {
      const c = fresh(n.text, params[i].type);
      scopes[scopes.length - 1].set(n.text, { type: params[i].type, c, fixed: false });
      return c;
    });
    returnOut = signature.filter((_, i) => params[i].out).flat();
    expect("{");
    const [, body] = capture(() => {
      while (!accept("}")) statement();
      if (returnOut.length) leave();
    });
    if (returns !== "void" && !hasReturn) fail(`${text} returns nothing`, token);
    scopes.pop();
    inside = undefined;
    if (main) mainBody = body;
    else bodies.push(`function ${fn.id}(${signature.flat().join(", ")}) {`, ...body, "}");
  }

  function layout(): void {
    expect("(");
    while (!accept(")")) at++ < tokens.length || fail("unfinished layout");
    if (accept("out")) {
      const type = typeName(), token = peek();
      declare(type, name(), token);
      expect(";");
      return;
    }
    expect("uniform");
    name();
    expect("{");
    while (!accept("}")) {
      const type = typeName(), token = peek(), text = name();
      if (uniforms.has(text)) fail(`${text} is declared twice`, token);
      uniforms.set(text, { type, c: fresh(text, type) });
      expect(";");
    }
    expect(";");
  }

  while (peek().kind !== "end") {
    const token = peek();
    if (accept("precision")) { name(); name(); expect(";"); continue; }
    if (accept("layout")) { layout(); continue; }
    if (accept("struct")) {
      const text = name(), fields: { name: string; type: string }[] = [];
      if (isType(text)) fail(`${text} is declared twice`, token);
      expect("{");
      while (!accept("}")) {
        const type = typeName();
        fields.push({ type, name: name() });
        expect(";");
      }
      expect(";");
      structs.set(text, fields);
      continue;
    }
    if (is("const") || peek(2).text !== "(") {
      if (!is("const") && !isType(token.text)) fail(`unsupported ${token.text}`, token);
      if (is("const")) fail("unsupported global const", token);
      declaration();
      expect(";");
      continue;
    }
    const returns = name(), label = peek(), text = name();
    expect("(");
    definition(returns, text, label);
  }
  if (!mainBody) throw new Error("glslCpu: the shader has no main");

  // Rows: inputs are read into locals, everything else in the uniform block is set once.
  const names = new Set([...io.inputs, ...(io.row === undefined ? [] : [io.row])]);
  const read: string[] = [], write: string[] = [];
  let inSize = 0, outSize = 0;
  for (const text of io.inputs) {
    const u = uniforms.get(text);
    if (!u) throw new Error(`glslCpu: the shader has no input ${text}`);
    if (parts(u.type).some(p => p !== "float")) throw new Error(`glslCpu: the input ${text} must be made of floats`);
    read.push(...u.c.map(id => `const ${id} = input[a + ${inSize++}];`));
  }
  if (io.row !== undefined) {
    const u = uniforms.get(io.row);
    if (u && u.type !== "uint") throw new Error(`glslCpu: the row number ${io.row} must be a uint`);
    if (u) read.push(`const ${u.c[0]} = (firstRow + i) >>> 0;`);
  }
  for (const text of io.outputs) {
    const g = scopes[0].get(text);
    if (!g) throw new Error(`glslCpu: the shader has no output ${text}`);
    if (parts(g.type).some(p => p !== "float")) throw new Error(`glslCpu: the output ${text} must be made of floats`);
    write.push(...g.c.map(id => `output[b + ${outSize++}] = ${id};`));
  }
  const shared = [...uniforms].filter(([text]) => !names.has(text));
  for (const text of names) {
    for (const id of uniforms.get(text)?.c ?? []) {
      if (bodies.some(line => new RegExp(`\\b${id}\\b`).test(line))) throw new Error(`glslCpu: a function reads the input ${text}`);
    }
  }
  const slots = new Map<string, { of: string[]; at: number }>();
  let used = 0;
  for (const [text, u] of shared) {
    slots.set(text, { of: parts(u.type), at: used });
    used += u.c.length;
  }
  const flat = shared.flatMap(([, u]) => u.c.map((id, i) => ({ id, of: parts(u.type)[i] })));
  let depth = 0;
  const indent = (all: string[]) => all.map(line => {
    if (line.startsWith("}")) depth--;
    const text = "  ".repeat(Math.max(0, depth)) + line;
    if (line.endsWith("{")) depth++;
    return text;
  });
  const code = indent([
    '"use strict";', "const F = Math.fround, R = new Float64Array(64);",
    ...flat.map(({ id, of }) => `let ${id} = ${zero(of)};`),
    ...bodies,
    "return {", "load(U) {", ...flat.map(({ id, of }, i) => `${id} = ${of === "bool" ? `U[${i}] !== 0` : `U[${i}]`};`), "},",
    "run(input, output, count, firstRow) {", "for (let i = 0; i < count; i++) {",
    `const a = i * ${inSize}, b = i * ${outSize};`, ...read, ...globals, ...mainBody, ...write, "}", "},", "};",
  ]).join("\n");
  const program = new Function(code)() as { load(values: Float64Array): void; run: Kernel["run"] };
  const values = new Float64Array(used), missing = new Set(shared.map(([text]) => text));
  let stale = true;

  return {
    code,
    uniforms: [...slots.keys()],
    set(text, value) {
      const slot = slots.get(text);
      if (!slot) return void fail(`the shader has no uniform ${JSON.stringify(text)}`, tokens[0]);
      const list = typeof value === "object" ? value : [value];
      if (list.length !== slot.of.length) throw new Error(`glslCpu: ${text} needs ${slot.of.length} numbers`);
      list.forEach((v, i) => {
        const x = Number(v);
        if (!Number.isFinite(x)) throw new Error(`glslCpu: ${text} needs finite numbers`);
        const of = slot.of[i];
        values[slot.at + i] = of === "float" ? Math.fround(x) : of === "bool" ? Number(!!x) : of === "uint" ? x >>> 0 : x | 0;
      });
      missing.delete(text);
      stale = true;
    },
    run(input, output, count, firstRow) {
      if (missing.size) throw new Error(`glslCpu: set ${[...missing].join(", ")} first`);
      if (input.length < count * inSize || output.length < count * outSize) throw new Error("glslCpu: the rows do not fit their arrays");
      if (stale) program.load(values);
      stale = false;
      program.run(input, output, count, firstRow);
    },
  };
}
