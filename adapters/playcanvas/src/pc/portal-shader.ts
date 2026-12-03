import { portalMathGlsl, PORTAL_TIMING } from "../portalMath.ts";
import type { PortalLook } from "../track.ts";

const varyings = `
flat varying float pFar;
flat varying float pDepth;
varying vec2 pScreen;
flat varying vec3 pViewC;
flat varying vec3 pViewN;
`;

export const shader = (look: PortalLook) => `
${varyings}
uniform float pTime, pRM, pSide, pGain, pGround, pLight, pNearId, pRingId;
uniform vec4 pClock;
uniform vec3 pLens, pC, pX, pY, pN;
${portalMathGlsl(look)}
`;

export const fragmentDecl = `
${varyings}
uniform float pRadiusNow;
uniform vec2 pTan;
`;

// Intersect the pixel ray with the oriented disc in camera space. A near
// splat in front of the intersection covers both the opening and its rim.
export const clipDisc = `
vec3 ray = vec3(pScreen * pTan, -1.0);
float denom = dot(ray, pViewN);
float t = dot(pViewC, pViewN) / denom;
vec3 q = t * ray - pViewC;
bool hit = pRadiusNow >= ${PORTAL_TIMING.openRadius} && denom < -1e-6 && t > 0.0 && dot(q, q) <= pRadiusNow * pRadiusNow;
float eps = 0.0001 * max(1.0, abs(t));
if (pFar > 0.5) {
  if (!hit || pDepth <= t + eps) discard;
} else if (hit && pDepth >= t - eps) {
  discard;
}
`;
