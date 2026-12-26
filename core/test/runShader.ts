// Runs the main function of a built WGSL fragment shader on the CPU, so a test can check what a pass draws and not
// only the helpers it is made of. It knows the part of WGSL that the TSL builder writes for full-screen passes.
type Matrix = { elements: number[] };
type Value = number | boolean | string | number[] | Matrix | { [field: string]: Value };
type Eval = (env: Record<string, Value>) => Value;
type Uniform = { name: string; node: { value: unknown } };
type Built = { fragmentShader: string; uniforms: { fragment: Uniform[] } };
/** Texture reads. `at` is a coordinate from 0 to 1, or whole texels for a load. */
export type Sample = (texture: object, at: number[], lod: number, load: boolean) => number[];

const plain = (v: unknown): Value => {
  if (typeof v === "number") return v;
  const x = v as { elements?: number[]; isTexture?: boolean; toArray?(): number[] };
  return x.elements ? { elements: x.elements } : x.isTexture ? x as unknown as Value : x.toArray!();
};
const map2 = (f: (a: number, b: number) => number) => (a: Value, b: Value): Value => {
  const x = a as number | number[], y = b as number | number[];
  if (Array.isArray(x)) return x.map((v, i) => f(v, Array.isArray(y) ? y[i] : y));
  return Array.isArray(y) ? y.map(v => f(x, v)) : f(+x, +y);
};
const map1 = (f: (a: number) => number) => (a: Value): Value => Array.isArray(a) ? a.map(f) : f(a as number);
const each = (f: (...v: number[]) => number) => (...args: Value[]): Value => {
  const long = args.find(Array.isArray) as number[] | undefined;
  const pick = (i: number) => f(...args.map(a => Array.isArray(a) ? a[i] : a as number));
  return long ? long.map((_, i) => pick(i)) : pick(0);
};
const product = map2((a, b) => a * b);
const ops: Record<string, [number, (a: Value, b: Value) => Value]> = {
  "||": [1, (a, b) => a || b], "&&": [2, (a, b) => a && b],
  "==": [3, (a, b) => a === b], "!=": [3, (a, b) => a !== b],
  "<": [4, (a, b) => a < b], ">": [4, (a, b) => a > b], "<=": [4, (a, b) => a <= b], ">=": [4, (a, b) => a >= b],
  "+": [5, map2((a, b) => a + b)], "-": [5, map2((a, b) => a - b)],
  "*": [6, (a, b) => {
    const m = (a as Matrix).elements;
    return m ? [0, 1, 2, 3].map(r => (b as number[]).reduce((sum, v, c) => sum + m[4 * c + r] * v, 0)) : product(a, b);
  }],
  "/": [6, map2((a, b) => a / b)],
};
const calls: Record<string, (...args: Value[]) => Value> = {
  min: map2(Math.min), max: map2(Math.max), pow: map2(Math.pow), step: map2((edge, x) => x >= edge ? 1 : 0),
  exp: map1(Math.exp), abs: map1(Math.abs), floor: map1(Math.floor), f32: v => +(v as number), u32: v => v, i32: v => v,
  clamp: each((x, lo, hi) => Math.min(Math.max(x, lo), hi)), mix: each((a, b, t) => a + (b - a) * t),
  smoothstep: each((a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }),
  normalize: v => (v as number[]).map(x => x / Math.hypot(...v as number[])),
  select: (no, yes, when) => when ? yes : no,
  tsl_coord_clampS_clampT_2d: map1(x => Math.min(1, Math.max(0, x))),
};

export function runShader(built: Built, sample: Sample) {
  const { fragmentShader } = built;
  const structs = new Map([...fragmentShader.matchAll(/struct (\w+) \{([^}]*)\}/g)]
    .map(([, name, body]) => [name, [...body.matchAll(/(\w+)\s*:/g)].map(m => m[1])]));
  const source = fragmentShader.slice(fragmentShader.indexOf("fn main("));
  const tokens = source.slice(source.indexOf("{") + 1).replace(/\/\/.*/g, "")
    .match(/vec[234]<\w+>|[A-Za-z_]\w*|\d[\w.]*(?:e-?\d+)?|\+\+|[<>=!]=|&&|\|\||\S/g)!;
  let at = 0;
  const take = (want?: string) => {
    const token = tokens[at++];
    if (want !== undefined && token !== want) throw Error(`expected ${want}, found ${tokens.slice(at - 6, at + 4).join(" ")}`);
    return token;
  };
  const list = (): Eval[] => {
    const items: Eval[] = [];
    take("(");
    while (tokens[at] !== ")") { items.push(expression()); if (tokens[at] === ",") at++; }
    take(")");
    return items;
  };
  function call(name: string): Eval {
    const args = list();
    const size = +(/^vec([234])/.exec(name)?.[1] ?? 0), fields = structs.get(name);
    if (size) return env => {
      const v = args.flatMap(a => a(env) as number | number[]);
      return v.length === 1 ? Array(size).fill(v[0]) : v;
    };
    if (fields) return env => Object.fromEntries(args.map((a, i) => [fields[i], a(env)]));
    if (name === "textureDimensions") return env => {
      const { width, height } = (args[0](env) as unknown as { image: { width: number; height: number } }).image;
      return [width, height];
    };
    if (name === "textureLoad") return env => sample(args[0](env) as object, args[1](env) as number[], args[2](env) as number, true);
    if (name === "textureSampleLevel") return env => sample(args[0](env) as object, args[2](env) as number[], args[3](env) as number, false);
    if (!calls[name]) throw Error("unknown function " + name);
    return env => calls[name](...args.map(a => a(env)));
  }
  function primary(): Eval {
    const token = take();
    let value: Eval;
    if (token === "(") { value = expression(); take(")"); }
    else if (token === "-") { const v = primary(); return env => product(v(env), -1); }
    else if (token === "!") { const v = primary(); return env => !v(env); }
    else if (/^\d/.test(token)) { const n = Number.parseFloat(token); value = () => n; }
    else if (tokens[at] === "(") value = call(token);
    else value = env => {
      if (!(token in env)) throw Error("unknown name " + token);
      return env[token];
    };
    while (tokens[at] === ".") {
      at++;
      const inner = value, field = take();
      value = env => {
        const v = inner(env);
        if (!Array.isArray(v)) return (v as Record<string, Value>)[field];
        const parts = [...field].map(c => v["xyzw".indexOf(c)]);
        return parts.length === 1 ? parts[0] : parts;
      };
    }
    return value;
  }
  function expression(level = 0): Eval {
    let left = primary();
    for (let op = ops[tokens[at]]; op && op[0] > level; op = ops[tokens[at]]) {
      at++;
      const a = left, b = expression(op[0]), run = op[1];
      left = env => run(a(env), b(env));
    }
    return left;
  }
  function block(): (env: Record<string, Value>) => void {
    const steps: ((env: Record<string, Value>) => void)[] = [];
    while (tokens[at] !== "}") {
      const token = take();
      if (token === "if") {
        take("(");
        const when = expression();
        take(")"); take("{");
        const yes = block();
        let no: typeof yes | undefined;
        if (tokens[at] === "else") { at++; take("{"); no = block(); }
        steps.push(env => when(env) ? yes(env) : no?.(env));
      } else if (token === "for") {
        // for ( var i : i32 = 0; i < 16; i ++ )
        take("("); take("var");
        const name = take();
        take(":"); take("i32"); take("=");
        const from = expression();
        take(";"); take(name); take("<");
        const to = expression();
        take(";"); take(name); take("++"); take(")"); take("{");
        const body = block();
        steps.push(env => { for (let i = from(env) as number; i < (to(env) as number); i++) { env[name] = i; body(env); } });
      } else if (token === "return") {
        expression(); take(";");
      } else if (token !== ";") {
        const name = token === "let" ? take() : token;
        const field = tokens[at] === "." ? (at++, take()) : undefined;
        take("=");
        const value = expression();
        take(";");
        steps.push(env => {
          if (field) (env[name] as Record<string, Value>)[field] = value(env);
          else env[name] = value(env);
        });
      }
    }
    take("}");
    return env => { for (const step of steps) step(env); };
  }
  const main = block();
  /** The outputs at a pixel of a target of this size, counted from its top left corner. */
  return (x: number, y: number, size: [number, number]) => {
    const values: Record<string, Value> = {};
    for (const { name, node } of built.uniforms.fragment) if (typeof node.value !== "undefined" && node.value !== null) values[name] = plain(node.value);
    const screen = built.fragmentShader.match(/fragCoord\.xy \/ render\.(\w+)/)?.[1];
    const output: Record<string, Value> = {};
    main({ ...values, object: values, render: screen ? { ...values, [screen]: size } : values, output, fragCoord: [x + 0.5, y + 0.5, 0, 1] });
    return output as Record<string, number[]>;
  };
}
