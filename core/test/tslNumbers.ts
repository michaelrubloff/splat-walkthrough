// The scalar/vector operations used by createSensorPass. Fn defers evaluation until the
// caller has filled the pass's orientation table and set the fragment coordinates.
type Value = Num | number;
const data = (v: Value) => typeof v === "number" ? [v] : v.v;
const scalar = (v: Value) => data(v)[0];
class Num {
  v: number[];
  constructor(...a: Value[]) { this.v = a.flatMap(data); }
  map(other: Value, fn: (x: number, y: number) => number): Num {
    const a = this.v, b = data(other);
    return new Num(...Array.from({ length: Math.max(a.length, b.length) }, (_, i) =>
      fn(a[i % a.length], b[i % b.length])));
  }
  add(b: Value) { return this.map(b, (x, y) => x + y); }
  sub(b: Value) { return this.map(b, (x, y) => x - y); }
  mul(b: Value) { return this.map(b, (x, y) => x * y); }
  div(b: Value) { return this.map(b, (x, y) => x / y); }
  negate() { return this.mul(-1); }
  oneMinus() { return this.negate().add(1); }
  floor() { return this.map(0, Math.floor); }
  equal(b: Value) { return scalar(this) === scalar(b); }
  lessThan(b: Value) { return { select: (yes: Num, no: Num) => scalar(this) < scalar(b) ? yes : no }; }
  toVar() { return this; }
  assign(b: Num) { this.v = b.v.slice(); }
  channel(i: number) {
    return Object.assign(new Num(this.v[i]), { addAssign: (b: Value) => { this.v[i] += scalar(b); } });
  }
  get x() { return this.channel(0); }
  get y() { return this.channel(1); }
  get z() { return this.channel(2); }
  get w() { return this.channel(3); }
  get r() { return this.x; }
  get g() { return this.y; }
  get b() { return this.z; }
  get xyz() { return new Num(...this.v.slice(0, 3)); }
  get xyx() { return new Num(this.x, this.y, this.x); }
  get yzx() { return new Num(this.y, this.z, this.x); }
}
export const float = (x: Value) => new Num(x);
export const int = (x: Value) => new Num(Math.trunc(scalar(x)));
export const vec2 = (...a: Value[]) => new Num(...a);
export const vec3 = (...a: Value[]) => new Num(...(a.length === 1 ? Array(3).fill(a[0]) : a));
export const vec4 = vec2;
export const fract = (x: Num) => x.sub(x.floor());
export const max = (x: Num, y: Value) => x.map(y, Math.max);
export const min = (x: Num, y: Value) => x.map(y, Math.min);
export const clamp = (x: Num, a: Value, b: Value) => min(max(x, a), b);
export const pow = (x: Num, n: Value) => x.map(n, Math.pow);
export const step = (edge: Value, x: Num) => x.map(edge, (a, b) => Number(a >= b));
export const mix = (a: Num, b: Num, t: Value) => a.add(b.sub(a).mul(t));
export const dot = (a: Num, b: Num) => float(a.mul(b).v.reduce((x, y) => x + y));
export const normalize = (a: Num) => a.div(Math.hypot(...a.v));
export const cross = ({ v: [a, b, c] }: Num, { v: [x, y, z] }: Num) => vec3(b*z-c*y, c*x-a*z, a*y-b*x);
export const Fn = (body: () => Num) => () => body;
export const Loop = (count: number, body: (arg: { i: Num }) => void) => {
  for (let i = 0; i < count; i++) body({ i: int(i) });
};
export const If = (condition: boolean, body: () => void) => { if (condition) body(); };
export const uniform = float;
export const uniformArray = (values: Num[]) => ({ element: (i: Num) => values[scalar(i)] });
export const screenCoordinate = vec2(0, 0), screenSize = vec2(0, 0), screenUV = vec2(0, 0);
export const samples: number[][] = [];
export const texture = () => ({
  sample(uv: Num) {
    samples.push(uv.v);
    return { level: () => ({ rgb: vec3(0) }) };
  },
});
export function fragment(quad: unknown, x: number, y: number, w: number, h: number) {
  screenCoordinate.v = [x, y];
  screenSize.v = [w, h];
  screenUV.v = [x / w, y / h];
  samples.length = 0;
  (quad as QuadMesh).material.fragmentNode();
  return samples;
}
// The unused ISP exports and the lightweight three/webgpu objects needed to hold the pass.
export const smoothstep = () => { throw new Error("unexpected ISP operation"); };
export class Vector2 extends Num {}
export class Vector3 extends Num {}
export class Vector4 extends Num {
  fromArray(values: number[], start: number) { this.v = values.slice(start, start + 4); }
}
export class NodeMaterial { fragmentNode!: () => Num; }
export class QuadMesh {
  material: NodeMaterial;
  constructor(material: NodeMaterial) { this.material = material; }
}
