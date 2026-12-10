/**
 * Phone camera simulation shaders.
 *
 * Pass A (sensor + EIS): for every output pixel, find the ray the stabilized
 * (virtual) camera wants, map it into the physical sensor using the stabilizer's
 * per-row orientation estimate, then integrate that sensor pixel over its
 * exposure window using the *raw* phone orientation. Gives rolling-shutter
 * wobble, gyro-residual motion blur, lens distortion and lateral CA, sampling a
 * single oversized reference render (rendered from the virtual orientation).
 *
 * Pass B (ISP): exposure/AWB gains, highlight shoulder, luma sharpening,
 * lens-shading residual, sensor noise, sRGB encode + dither.
 */
export const QTAB = 16;

export const quadVert = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const sensorFrag = /* glsl */ `
precision highp float;
varying vec2 vUv;
layout(location = 0) out highp vec4 outColor;
uniform sampler2D tRef;
uniform vec2 refTan;      // tan(half fov) of the reference render
uniform vec2 outTan;      // tan(half fov) of the output (ideal, undistorted)
uniform vec4 qTab[${QTAB}]; // raw orientation relative to reference, over the frame window
uniform float tabT0;
uniform float tabT1;
uniform float readout;    // rolling-shutter readout time, s
uniform float exposure;   // exposure time, s
uniform float rsCorr;     // fraction of rolling shutter the stabilizer corrects
uniform float k1;         // residual barrel distortion
uniform float ca;         // lateral chromatic aberration (radial scale difference)
uniform float bloom;
uniform float bloomLod;   // log2(min(width, height) / 1080): keeps the glow the same optical size at 4K/6K and upright
uniform float seed;

vec3 qrot(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
vec4 qconj(vec4 q) { return vec4(-q.xyz, q.w); }
vec4 qAt(float t) {
  float f = clamp((t - tabT0) / (tabT1 - tabT0), 0.0, 1.0) * float(${QTAB - 1});
  int i = int(min(floor(f), float(${QTAB - 2})));
  float a = f - float(i);
  vec4 q0 = qTab[i];
  vec4 q1 = qTab[i + 1];
  if (dot(q0, q1) < 0.0) q1 = -q1;
  return normalize(mix(q0, q1, a));
}
vec4 nlerpQ(vec4 a, vec4 b, float t) {
  if (dot(a, b) < 0.0) b = -b;
  return normalize(mix(a, b, t));
}
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec3 toLinear(vec3 c) {
  c = max(c, 0.0);
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}
vec2 refUv(vec3 r) {
  vec2 ndc = vec2(r.x / -r.z, r.y / -r.z) / refTan;
  return ndc * 0.5 + 0.5;
}

const int TAPS = 10;

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  vec2 pd = p * outTan;
  float r2 = dot(pd, pd) / dot(outTan, outTan);   // 0 center .. 1 corner
  float distort = 1.0 + k1 * r2;

  float rowT = (1.0 - vUv.y) * readout;           // sensor reads top to bottom
  vec4 qMid = qAt(0.5 * readout);
  vec4 qE = nlerpQ(qMid, qAt(rowT), rsCorr);      // stabilizer's estimate for this row
  vec4 qEi = qconj(qE);
  float jitter = hash12(gl_FragCoord.xy + seed * 17.0);

  vec3 acc = vec3(0.0);
  vec3 centerRay = vec3(0.0);
  for (int k = 0; k < TAPS; k++) {
    float tt = rowT + ((float(k) + jitter) / float(TAPS) - 0.5) * exposure;
    vec4 qR = qAt(tt);
    for (int ch = 0; ch < 3; ch++) {
      float cs = 1.0 + ca * r2 * float(1 - ch);   // R slightly outward, B inward
      vec3 d = normalize(vec3(pd * distort * cs, -1.0));
      vec3 sr = qrot(qEi, d);                      // into sensor coordinates
      vec3 r = qrot(qR, sr);                       // what that sensor pixel saw at time tt
      vec3 c = toLinear(textureLod(tRef, refUv(r), 0.0).rgb);
      acc[ch] += c[ch];
      if (k == TAPS / 2 && ch == 1) centerRay = r;
    }
  }
  vec3 col = acc / float(TAPS);

  // veiling glare / bloom around bright windows
  vec2 cu = refUv(centerRay);
  vec3 g1 = toLinear(textureLod(tRef, cu, 4.0 + bloomLod).rgb);
  vec3 g2 = toLinear(textureLod(tRef, cu, 6.0 + bloomLod).rgb);
  vec3 glow = max(0.6 * g1 + 0.4 * g2 - 0.55, 0.0);
  col += glow * bloom;

  outColor = vec4(col, 1.0);
}
`;

export const ispFrag = /* glsl */ `
precision highp float;
varying vec2 vUv;
layout(location = 0) out highp vec4 outColor;
uniform sampler2D tA;
uniform vec2 texel;
uniform float gain;       // auto-exposure, linear multiplier
uniform vec3 wb;          // auto white balance gains
uniform float sharpen;
uniform float shading;    // residual lens shading at the corners (fraction)
uniform float noiseAmt;
uniform float seed;
uniform vec2 aspect;      // (1, h/w)

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash12(i), b = hash12(i + vec2(1, 0)), c = hash12(i + vec2(0, 1)), d = hash12(i + vec2(1, 1));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y) * 2.0 - 1.0;
}
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 toSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
float shoulder(float x) {
  const float s = 0.88;
  return x < s ? x : s + (1.0 - s) * tanh((x - s) / (1.0 - s));
}

void main() {
  vec3 c = texture(tA, vUv).rgb;
  // phone-style sharpening on luma (unsharp mask), halo-limited
  vec3 n4 = texture(tA, vUv + vec2(texel.x, 0.0)).rgb + texture(tA, vUv - vec2(texel.x, 0.0)).rgb +
            texture(tA, vUv + vec2(0.0, texel.y)).rgb + texture(tA, vUv - vec2(0.0, texel.y)).rgb;
  vec3 d4 = texture(tA, vUv + texel).rgb + texture(tA, vUv - texel).rgb +
            texture(tA, vUv + vec2(texel.x, -texel.y)).rgb + texture(tA, vUv + vec2(-texel.x, texel.y)).rgb;
  vec3 blur = (c * 4.0 + n4 * 2.0 + d4) / 16.0;
  float detail = clamp(luma(c) - luma(blur), -0.05, 0.05);
  c = max(c + detail * sharpen, 0.0);

  // exposure + white balance in linear light
  c *= gain * wb;
  // lens shading residual
  vec2 q = (vUv * 2.0 - 1.0) * aspect;
  float r2 = dot(q, q) / dot(aspect, aspect);
  c *= 1.0 - shading * pow(r2, 1.5);
  c = vec3(shoulder(c.r), shoulder(c.g), shoulder(c.b));

  vec3 s = toSrgb(c);
  // sensor noise after denoise: fine + slightly blotchy luma, a little chroma, more in shadows
  float y = luma(s);
  float sigma = noiseAmt * (0.7 + 0.6 * (1.0 - y)) * smoothstep(0.0, 0.06, y) * (1.0 - smoothstep(0.92, 1.0, y));
  vec2 px = gl_FragCoord.xy;
  float fine = hash12(px + seed * 131.0) * 2.0 - 1.0;
  float blot = vnoise(px / 1.7 + seed * 19.3);
  float nl = (0.45 * fine + 0.8 * blot) * sigma;
  vec2 nc = vec2(vnoise(px / 2.3 + seed * 7.1 + 50.0), vnoise(px / 2.3 + seed * 5.3 + 90.0)) * sigma * 0.35;
  s += nl + vec3(nc.x, -0.5 * (nc.x + nc.y), nc.y);
  // dither to avoid banding in the 8-bit output
  s += (hash12(px * 1.37 + seed) - 0.5) / 255.0;
  outColor = vec4(clamp(s, 0.0, 1.0), 1.0);
}
`;
