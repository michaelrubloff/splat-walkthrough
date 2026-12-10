export type Node = { value?: number | { toArray(): number[] }; node?: Node; nodes?: Node[]; op?: string; method?: string;
  aNode?: Node; bNode?: Node; cNode?: Node; components?: string; condNode?: Node; ifNode?: Node; elseNode?: Node };
/** Channel i of a TSL expression. A test can supply the sampled texture, position or footprint at a fragment. */
export function evaluate(e: Node, i: number, sample?: (node: Node, channel: number) => number | undefined): number {
  const input = sample?.(e, i);
  if (input !== undefined) return input;
  const read = (n: Node, j = i) => evaluate(n, j, sample);
  if (e.value !== undefined) return typeof e.value === "number" ? e.value : e.value.toArray()[i];
  if (e.condNode) return read(e.condNode, 0) ? read(e.ifNode!) : read(e.elseNode!);
  if (e.components) {
    const c = e.components.length === 1 ? e.components : e.components[i];
    return read(e.node!, Math.max("xyzw".indexOf(c), "rgba".indexOf(c)));
  }
  if (e.nodes) return read(e.nodes[Math.min(i, e.nodes.length - 1)], 0);
  if (!e.op && !e.method && e.node) return read(e.node); // a variable, or a scalar made a vector
  const a = () => read(e.aNode!), b = () => read(e.bNode!), c = () => read(e.cNode!);
  const sum3 = (f: (k: number) => number) => f(0) + f(1) + f(2);
  switch (e.op ?? e.method) {
    case "+": return a() + b();
    case "-": return a() - b();
    case "*": return a() * b();
    case "/": return a() / b();
    case ">=": return a() >= b() ? 1 : 0;
    case "<": return a() < b() ? 1 : 0;
    case ">": return a() > b() ? 1 : 0;
    case "min": return Math.min(a(), b());
    case "max": return Math.max(a(), b());
    case "clamp": return Math.min(Math.max(a(), b()), c());
    case "oneMinus": return 1 - a();
    case "abs": return Math.abs(a());
    case "fract": return a() - Math.floor(a());
    case "exp": return Math.exp(a());
    case "tanh": return Math.tanh(a());
    case "sin": return Math.sin(a());
    case "smoothstep": {
      const t = Math.min(1, Math.max(0, (c() - a()) / (b() - a())));
      return t * t * (3 - 2 * t);
    }
    case "sqrt": return Math.sqrt(a());
    case "pow": return a() ** b();
    case "mix": return a() + (b() - a()) * c();
    case "step": return b() >= a() ? 1 : 0;
    case "dot": return sum3(k => read(e.aNode!, k) * read(e.bNode!, k));
    case "length": return Math.sqrt(sum3(k => read(e.aNode!, k) ** 2));
    default: throw new Error(`unexpected node ${e.op ?? e.method}`);
  }
}
