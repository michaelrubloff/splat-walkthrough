import assert from "node:assert/strict";
import { test } from "node:test";
import { compileGlsl } from "../scripts/glslCpu.mts";

const f = Math.fround;
/** Run `body`, which reads the vec4s a and b, the uint row and the uniforms, and writes the vec4 result. */
function run(body: string, { a = [0, 0, 0, 0], b = [0, 0, 0, 0], row = 0, before = "", uniforms = "", set = {} }: {
  a?: number[]; b?: number[]; row?: number; before?: string; uniforms?: string; set?: Record<string, number | boolean | number[]>;
} = {}) {
  const kernel = compileGlsl(`#version 300 es
    precision highp float;
    layout( location = 0 ) out vec4 fragColor;
    layout( std140 ) uniform object { vec4 a; vec4 b; uint row; ${uniforms} };
    vec4 result;
    ${before}
    void main() { ${body} }`, { inputs: ["a", "b"], outputs: ["result"], row: "row" });
  for (const [name, value] of Object.entries(set)) kernel.set(name, value);
  const out = new Float32Array(4);
  kernel.run(new Float32Array([...a, ...b]), out, 1, row);
  return [...out];
}
const near = (actual: number[], expected: number[], tolerance = 1e-6) => {
  assert.equal(actual.length, expected.length);
  actual.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) <= tolerance, `${i}: ${v} is not ${expected[i]} (${actual})`));
};

test("arithmetic is rounded to 32 bits at each step", { timeout: 5000 }, () => {
  // 16777216 + 1 is 16777216 in 32 bits, so the sum differs from the 64-bit one.
  assert.deepEqual(run("result = vec4( ( a.x + 1.0 ) - a.x, a.y * b.y, a.y / b.y, - a.y );", { a: [16777216, 0.1, 0, 0], b: [0, 0.3, 0, 0] }),
    [0, f(f(0.1) * f(0.3)), f(f(0.1) / f(0.3)), -f(0.1)]);
  assert.deepEqual(run("result = vec4( 0.1, -1e9, .5, 2. );"), [f(0.1), -1e9, 0.5, 2]);
});

test("built-ins match values worked by hand", { timeout: 5000 }, () => {
  const cases: [string, number[]][] = [
    ["vec4( mod( -1.0, 3.0 ), mod( 7.5, 2.0 ), fract( -0.25 ), floor( -1.5 ) )", [2, 1.5, 0.75, -2]],
    ["vec4( ceil( -1.5 ), trunc( -1.5 ), sign( -2.0 ), abs( -2.0 ) )", [-1, -1, -1, 2]],
    ["vec4( smoothstep( 0.0, 2.0, 0.5 ), smoothstep( 0.0, 2.0, 3.0 ), smoothstep( 1.0, 0.0, 0.25 ), step( 1.0, 1.0 ) )", [0.15625, 1, 0.84375, 1]],
    ["vec4( step( 1.0, 0.5 ), mix( 2.0, 4.0, 0.25 ), clamp( 5.0, 0.0, 1.0 ), clamp( -5.0, 0.0, 1.0 ) )", [0, 2.5, 1, 0]],
    ["vec4( atan( 1.0, -1.0 ), atan( -1.0, -1.0 ), atan( 1.0 ), asin( 1.0 ) )", [2.3561945, -2.3561945, 0.7853982, 1.5707963]],
    ["vec4( acos( -1.0 ), sin( 0.5 ), cos( 0.5 ), tan( 0.5 ) )", [3.1415927, 0.47942554, 0.87758256, 0.5463025]],
    ["vec4( exp( 1.0 ), log( 2.0 ), exp2( 3.0 ), log2( 8.0 ) )", [2.7182818, 0.6931472, 8, 3]],
    ["vec4( pow( 2.0, 0.5 ), sqrt( 9.0 ), inversesqrt( 4.0 ), radians( 180.0 ) )", [1.4142135, 3, 0.5, 3.1415927]],
    ["vec4( sinh( 1.0 ), cosh( 1.0 ), tanh( 1.0 ), max( 1.0, 2.0 ) )", [1.1752012, 1.5430806, 0.7615942, 2]],
    ["vec4( cross( vec3( 1.0, 2.0, 3.0 ), vec3( 4.0, 5.0, 6.0 ) ), dot( vec2( 1.0, 2.0 ), vec2( 3.0, 4.0 ) ) )", [-3, 6, -3, 11]],
    ["vec4( length( vec3( 2.0, 3.0, 6.0 ) ), distance( vec2( 1.0, 1.0 ), vec2( 4.0, 5.0 ) ), normalize( vec2( 3.0, 4.0 ) ) )", [7, 5, 0.6, 0.8]],
    ["vec4( min( vec2( 1.0, 5.0 ), 3.0 ), max( vec2( 1.0, 5.0 ), vec2( 2.0, 4.0 ) ) )", [1, 3, 2, 5]],
    ["vec4( float( min( 3, 2 ) ), float( abs( -3 ) ), float( 7 / 2 ), float( 7 % 4 ) )", [2, 3, 3, 3]],
  ];
  for (const [code, expected] of cases) near(run(`result = ${code};`), expected);
});

test("matrices are column by column", { timeout: 5000 }, () => {
  const m = "mat2( 1.0, 2.0, 3.0, 4.0 )";
  near(run(`result = vec4( ${m} * vec2( 5.0, 6.0 ), vec2( 5.0, 6.0 ) * ${m} );`), [23, 34, 17, 39]);
  // The columns of m * n are m times the columns of n.
  near(run(`mat2 p = ${m} * mat2( 0.0, 1.0, 1.0, 0.0 ); result = vec4( p * vec2( 1.0, 0.0 ), p * vec2( 0.0, 1.0 ) );`), [3, 4, 1, 2]);
  near(run("result = mat4( 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 5.0, 6.0, 7.0, 1.0 ) * vec4( a.xyz, 1.0 );", { a: [1, 2, 3, 0] }), [6, 8, 10, 1]);
  near(run("result = vec4( mat3( 2.0 ) * vec3( 1.0, 2.0, 3.0 ), 0.0 );"), [2, 4, 6, 0]);
});

test("whole numbers wrap as 32-bit words", { timeout: 5000 }, () => {
  assert.deepEqual(run("result = vec4( float( ( row * 747796405u ) + 2891336453u ), float( row >> 28u ), float( ( row << 1u ) ), float( row ^ 1u ) );", { row: 4294967295 }),
    [f((Math.imul(-1, 747796405) + 2891336453) >>> 0), 15, f(4294967294), f(4294967294)]);
  assert.deepEqual(run("result = vec4( float( uint( 3.9 ) ), float( int( -3.9 ) ), float( -7 / 2 ), float( 2147483647 + 1 ) );"), [3, -3, -3, -2147483648]);
  assert.deepEqual(run("result = vec4( float( bool( row ) ), float( 0u - 1u ), float( ~ 0u ), 0.0 );", { row: 5 }), [1, f(4294967295), f(4294967295), 0]);
});

test("the right side is worked out before any part of the left is written", { timeout: 5000 }, () => {
  assert.deepEqual(run("result = a; result.xz = result.zx; result.yw = ( result.wy * vec2( 2.0 ) );", { a: [1, 2, 3, 4] }), [3, 8, 1, 4]);
  assert.deepEqual(run("result = a; result.xyz += result.zxy;", { a: [1, 2, 3, 4] }), [4, 3, 5, 4]);
});

test("functions take overloads and write through inout", { timeout: 5000 }, () => {
  const before = `
    float pick( float x ) { return 1.0; }
    float pick( vec2 x ) { return 2.0; }
    vec2 swap( vec2 v ) { return v.yx; }
    void move( in float by, inout vec2 p, out float was ) { was = p.x; if ( by < 0.0 ) { p = vec2( 0.0 ); return; } p += vec2( by ); by = 9.0; }`;
  assert.deepEqual(run("float was; float by = 3.0; vec2 p = a.xy; move( by, p, was ); result = vec4( p, was, by );", { a: [1, 2, 0, 0], before }), [4, 5, 1, 3]);
  assert.deepEqual(run("float was; result = a; move( -1.0, result.zw, was );", { a: [1, 2, 3, 4], before }), [1, 2, 0, 0]);
  assert.deepEqual(run("result = vec4( pick( a.x ), pick( a.xy ), swap( swap( a.xy ).yx ) );", { a: [1, 2, 0, 0], before }), [1, 2, 2, 1]);
});

test("structs, loops, breaks and choices", { timeout: 5000 }, () => {
  const before = "struct Item { vec2 at; float size; }; float twice( float x ) { return x * 2.0; }";
  assert.deepEqual(run("Item i = Item( a.xy, 3.0 ); Item j = i; j.at.y = 7.0; result = vec4( i.at, j.at.y, j.size );", { a: [1, 2, 0, 0], before }), [1, 2, 7, 3]);
  assert.deepEqual(run(`float n = 0.0;
    for ( int x = 0; x < 3; x ++ ) { for ( int y = -1; y <= 5; y ++ ) { if ( y == 1 ) { break; } n = n + 1.0; } }
    result = vec4( n, 0.0, 0.0, 0.0 );`), [6, 0, 0, 0]);
  // A function call on the unused side of a choice must not run its statements into the other.
  assert.deepEqual(run("result = vec4( a.x > 0.0 ? twice( a.x ) : twice( a.y ), ( a.x > 5.0 && twice( a.x ) > 0.0 ) ? 1.0 : 2.0, ( a.x > 0.0 || twice( a.x ) > 9.0 ) ? 3.0 : 4.0, 0.0 );",
    { a: [1, 2, 0, 0], before }), [2, 2, 3, 0]);
  // Each row starts clean.
  const kernel = compileGlsl("layout( std140 ) uniform object { float x; }; float sum; float result; void main() { sum = sum + x; result = sum; }",
    { inputs: ["x"], outputs: ["result"] });
  const out = new Float32Array(3);
  kernel.run(new Float32Array([1, 2, 3]), out, 3, 0);
  assert.deepEqual([...out], [1, 2, 3]);
});

test("uniforms go in as numbers and must all be set", { timeout: 5000 }, () => {
  const uniforms = "float k; vec2 v; uint on; int n; bool flag;";
  const body = "result = vec4( k, v.y, bool( on ) && flag ? 1.0 : 0.0, float( n ) );";
  assert.deepEqual(run(body, { uniforms, set: { k: 0.1, v: [1, 2], on: true, n: -3, flag: true } }), [f(0.1), 2, 1, -3]);
  assert.throws(() => run(body, { uniforms, set: { k: 1 } }), /set v, on, n, flag first/);
  assert.throws(() => run(body, { uniforms, set: { k: NaN } }), /finite/);
  assert.throws(() => run(body, { uniforms, set: { v: [1] } }), /needs 2 numbers/);
  assert.throws(() => run(body, { uniforms, set: { missing: 1 } }), /no uniform "missing"/);
});

test("anything the builder does not write is refused by name", { timeout: 5000 }, () => {
  const refusals: [string, RegExp][] = [
    ["result = wobble( a );", /unsupported function wobble/],
    ["while ( true ) { }", /while/],
    ["result = texture( map, a.xy );", /unknown name map/],
    ["result = texelFetch( a );", /unsupported function texelFetch/],
    ["result = constructor;", /unknown name constructor/],
    ["result = vec4( toString( 1.0 ) );", /unsupported function toString/],
    ["result.constructor = 1.0;", /unsupported vec4\.constructor/],
    ["result = a + 1;", /unsupported vec4 \+ int/],
    ["result = vec3( 1.0 );", /cannot put vec3 in vec4/],
    ["a = result;", /cannot assign to a/],
    ["result = vec4( 1.0, 2.0 );", /vec4 needs 4 values/],
    ["float x[ 3 ];", /array/],
    ["discard;", /discard/],
    ["dvec2 x;", /dvec2/],
    ["break;", /break outside a loop/],
    ["result = vec4( 1e99 );", /out of range 1e99/],
    ["result = a @ b;", /unexpected character "@"/],
  ];
  for (const [body, message] of refusals) assert.throws(() => run(body), message, body);
  assert.throws(() => compileGlsl("#define X 1\nvoid main() { }", { inputs: [], outputs: [] }), /line 1: unsupported directive #define/);
  assert.throws(() => compileGlsl("uniform sampler2D map; void main() { }", { inputs: [], outputs: [] }), /unsupported uniform/);
  assert.throws(() => run("result = vec4( leak( ) );", { before: "float leak( ) { return result.x; }" }), /reads the global result/);
});

test("names from the shader never reach the JavaScript bare", { timeout: 5000 }, () => {
  const kernel = compileGlsl(`layout( std140 ) uniform object { float process; };
    float globalThis; float require( float eval ) { return eval; } void main() { globalThis = require( process ); }`,
  { inputs: ["process"], outputs: ["globalThis"] });
  assert.doesNotMatch(kernel.code, /(?<![\w])(?:process|globalThis|require|eval)\b/);
  const out = new Float32Array(1);
  kernel.run(new Float32Array([4]), out, 1, 0);
  assert.equal(out[0], 4);
});
