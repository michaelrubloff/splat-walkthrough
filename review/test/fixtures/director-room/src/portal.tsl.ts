import { TSL, type TslNode as Node } from "@sparkjsdev/radix";
import { fxHashI } from "./fx.tsl.ts";
import { PORTAL_COLORS as Color, PORTAL_FATES as Fate, PORTAL_MOTION as Motion, PORTAL_TIMING as Time } from "./portalMath.ts";
import type { PortalLook } from "./track.ts";

const { If, atan, clamp, cos, dot, exp, float, floor, int, length, max, min, mix, pow,
  select, sin, smoothstep, step, vec3, vec4 } = TSL;

// GLSL twin of pHash, including its unsigned shifts and products.
const pHash = fxHashI;

// GLSL twin of pEase.
function pEase(x: Node) {
  const m = clamp(x, 0, 1).oneMinus();
  return m.mul(m).mul(m).oneMinus();
}

// GLSL twin of pSmooth.
function pSmooth(x: Node) {
  const u = clamp(x, 0, 1);
  return u.mul(u).mul(float(3).sub(u.mul(2)));
}

// GLSL twin of pRadius.
function pRadius(t: Node, clk: Node, rm: Node) {
  return rm.mul(pEase(t.sub(clk.x).div(clk.y))).mul(pSmooth(t.sub(clk.z).div(clk.w)).oneMinus());
}

// GLSL twin of pArc.
function pArc(a: Node, t: Node) {
  const phase = a.mul(Color.arcFreq1).add(sin(a.mul(Color.arcFreq2).add(t.mul(Color.arcSpeed2))).mul(Color.arcModAmp))
    .add(t.mul(Color.arcSpeed1));
  return pSmooth(sin(phase).mul(0.5).add(0.5)).mul(Color.arcAmp).add(Color.arcBase);
}

// GLSL twin of portalPeelFade.
const portalPeelFade = (start: Node, end: Node, t: Node) => smoothstep(start, end, t).oneMinus();

type Fields = { pos: Node; scl: Node; rgba: Node };

export function createPortalShaders(look: PortalLook, onRim: (point: Node) => Node = p => p) {
  // The GLSL templates embed look colors and spin to four decimal places.
  const color = (v: number[]) => vec3(...v.map(x => Number(x.toFixed(4))));
  const spin = float(Number(look.spin.toFixed(4)));
  const sparkEnd = look.ring + look.sparks * look.trail;

  // GLSL twin of pEmber.
  function pEmber(u: Node) {
    const mid = mix(color(look.ember[0]), color(look.ember[1]), smoothstep(0, Color.emberMidStop, u));
    return mix(mid, color(look.ember[2]), smoothstep(Color.emberMidStop, 1, u));
  }

  // GLSL twin of portalRingSplat. Outputs are local to the disc frame.
  function portalRingSplat(i: Node, t: Node, clk: Node, rm: Node, sgn: Node, gain: Node, gnd: Node) {
    const radius = pRadius(t, clk, rm);
    const end = clk.z.add(clk.w);
    const lit = smoothstep(clk.x.add(Time.igniteFadeStart), clk.x.add(Time.igniteFadeEnd), t).mul(step(Time.minRadius, radius));
    const pos = vec3(0).toVar();
    const rgb = vec3(0).toVar();
    const alpha = float(0).toVar();
    const scale = float(0).toVar();
    If(i.lessThan(int(look.ring)), () => {
      const life = pHash(i, 1).mul(Time.ringLifeSpan).add(Time.ringLifeBase);
      const cycle = t.div(life).add(pHash(i, 2));
      const n = floor(cycle);
      const phase = cycle.sub(n);
      const a0 = pHash(i, n.add(3)).mul(Motion.twoPi);
      const w = pArc(a0, t);
      const ang = a0.add(spin.mul(t));
      const rr = radius.mul(w.mul(Motion.ringRadiusArc).add(Motion.ringRadiusBase)
        .mul(pHash(i, n.add(4)).sub(0.5)).add(1)).add(pHash(i, 5).sub(0.5).mul(Motion.ringRadiusJitter));
      pos.assign(onRim(vec3(cos(ang).mul(rr), sin(ang).mul(rr), sgn.mul(pHash(i, 6).mul(Motion.ringZSpan).add(Motion.ringZBase)))));
      const hot = phase.oneMinus().mul(w);
      rgb.assign(pEmber(float(Color.ringEmberBase).sub(hot.mul(Color.ringEmberHot))));
      const keep = w.mul(Color.ringKeepArc).add(Color.ringKeepBase).mul(smoothstep(0, Color.ringKeepRadiusMax, radius.div(rm)));
      alpha.assign(hot.mul(Color.ringAlphaHot).add(Color.ringAlphaBase).mul(lit).mul(step(pHash(i, n.add(7)), keep)));
      scale.assign(hot.mul(Color.ringScaleHot).add(Color.ringScaleBase));
    }).ElseIf(i.lessThan(int(sparkEnd)), () => {
      const k = i.sub(int(look.ring));
      const s = k.div(int(look.trail));
      const j = k.sub(s.mul(int(look.trail)));
      const life = pHash(s, 11).mul(Time.sparkLifeSpan).add(Time.sparkLifeBase);
      const cycle = t.div(life).add(pHash(s, 12));
      const n = floor(cycle);
      const head = cycle.sub(n).mul(life);
      const birth = t.sub(head);
      const age = head.sub(float(j).mul(Time.sparkTrailStep));
      const rb = pRadius(birth, clk, rm);
      const a0 = pHash(s, n.add(14)).mul(Motion.twoPi);
      const opened = clk.x.add(clk.y);
      const busy = max(smoothstep(opened, opened.add(Time.sparkBusyOpenTail), birth).oneMinus(),
        smoothstep(clk.z.sub(Time.sparkBusyCloseHalf), clk.z.add(Time.sparkBusyCloseHalf), birth).mul(Time.sparkBusyClosePeak));
      const rate = mix(Time.sparkRateMin, Time.sparkRateMax, busy).mul(pArc(a0, birth).mul(Color.sparkRateArcSpan).add(Color.sparkRateArcBase));
      If(age.greaterThan(0).and(birth.greaterThan(clk.x.sub(Time.sparkBirthLead))).and(birth.lessThan(end))
        .and(pHash(s, n.add(13)).lessThan(rate)), () => {
        const ang = a0.add(spin.mul(birth));
        const er = vec3(cos(ang), sin(ang), 0);
        const et = vec3(sin(ang).negate(), cos(ang), 0);
        const v = pHash(s, n.add(15)).mul(Motion.sparkTangentSpan).mul(pHash(s, n.add(18))).mul(Motion.sparkTangentScale).add(Motion.sparkTangentBase);
        const vel = et.mul(v).add(er.mul(pHash(s, n.add(16)).mul(Motion.sparkRadialSpan).add(Motion.sparkRadialBase)))
          .add(vec3(0, 0, sgn.mul(pHash(s, n.add(17)).mul(Motion.sparkNormalSpan).add(Motion.sparkNormalBase))));
        const ad = exp(age.mul(-Motion.drag)).oneMinus().div(Motion.drag);
        // Only the birth position follows the contour. Keep flight, gravity and floor bounce in meters.
        pos.assign(onRim(er.mul(rb)).add(vec3(0, 0, sgn.mul(Motion.sparkZBase))).add(vel.mul(ad))
          .add(vec3(0, -1, 0).mul(Motion.gravity).mul(age).mul(age)));
        const gy = gnd.add(Motion.groundOffset);
        If(pos.y.lessThan(gy), () => { pos.y.assign(gy.add(gy.sub(pos.y).mul(Motion.bounceRestitution))); });
        const u = age.div(life);
        const tail = float(j).div(look.trail).oneMinus();
        rgb.assign(pEmber(u.mul(Color.sparkEmberAge).add(tail.oneMinus().mul(Color.sparkEmberTail))));
        alpha.assign(u.oneMinus().mul(tail).mul(rb.mul(Color.sparkAlphaRadiusSpan).div(rm).add(Color.sparkAlphaRadiusBase)));
        scale.assign(u.mul(Color.sparkScaleAgeFade).oneMinus().mul(Color.sparkScaleMax)
          .mul(tail.mul(Color.sparkScaleTailSpan).add(Color.sparkScaleTailBase)));
      });
    }).Else(() => {
      const g = float(i.sub(int(sparkEnd)));
      const a0 = g.div(Math.max(1, look.haze)).mul(Motion.twoPi);
      const ang = a0.add(t.mul(Motion.hazeSpin));
      pos.assign(onRim(vec3(cos(ang).mul(radius), sin(ang).mul(radius), sgn.mul(Motion.hazeZ))));
      rgb.assign(color(look.hazeRgb).div(gain).mul(Color.hazeRgbScale));
      alpha.assign(lit.mul(Color.hazeAlpha).mul(pArc(a0.add(t.mul(Color.hazeArcSpin)), t))
        .mul(smoothstep(Color.hazeRadiusMin, Color.hazeRadiusMax, radius.div(rm))));
      scale.assign(sin(t.mul(Color.hazeScaleFreq).add(g)).mul(Color.hazeScaleAmp).add(Color.hazeScaleBase));
    });
    return { pos, scl: vec3(scale), rgba: vec4(rgb.mul(select(i.lessThan(int(sparkEnd)), gain, float(1))), alpha) };
  }

  // GLSL twin of portalSurfaceLight.
  function portalSurfaceLight(pos: Node, t: Node, radius: Node, rm: Node, center: Node, light: Node, rgb: Node) {
    If(light.greaterThan(0).and(radius.greaterThan(Time.minRadius)), () => {
      const d = length(pos.sub(center));
      const flick = sin(t.mul(Color.surfaceFlickFreq1)).mul(Color.surfaceFlickAmp)
        .mul(sin(t.mul(Color.surfaceFlickFreq2).add(Color.surfaceFlickPhase2))).add(Color.surfaceFlickBase);
      const fall = radius.div(rm).mul(flick).mul(light).div(d.mul(Color.surfaceFalloff).mul(d).add(1));
      const warm = min(rgb.mul(color(look.lightTint[0])).add(color(look.lightTint[1])), vec3(Color.surfaceWarmMax));
      rgb.assign(mix(rgb, warm, clamp(fall.mul(Color.surfaceMixGain), 0, Color.surfaceMixMax)));
    });
  }

  // GLSL twin of portalPeelSplat.
  function portalPeelSplat(i: Node, t: Node, clk: Node, rm: Node, radius: Node, gain: Node,
    cam: Node, center: Node, normal: Node, ex: Node, ey: Node, fields: Fields) {
    const { pos, scl, rgba } = fields;
    const rel = pos.sub(cam).toVar();
    const dn = dot(rel, normal);
    const pd = dot(center.sub(cam), normal);
    If(dn.lessThan(-Motion.peelRayEps), () => {
      const s = pd.div(dn);
      If(s.greaterThan(0).and(s.lessThan(1)).and(length(rel).mul(s.oneMinus()).lessThan(Motion.peelMaxBehind)), () => {
        const q = cam.add(rel.mul(s)).sub(center);
        const rho = length(q);
        If(rho.lessThan(rm), () => {
          const tau = pow(max(0, rho.div(rm).oneMinus()), 1 / 3).oneMinus();
          const age = t.sub(clk.x.add(clk.y.mul(tau)));
          If(age.greaterThan(0), () => {
            const d1 = pHash(i, 21).mul(Time.peelRushSpan).add(Time.peelRushBase);
            const k = smoothstep(0, d1, age);
            const ar = min(age, d1);
            const phi = atan(dot(q, ey), dot(q, ex)).add(pHash(i, 22).mul(Motion.peelSwirlSpan).add(Motion.peelSwirlBase).mul(ar).mul(spin));
            const rim = max(radius, Motion.peelMinRim).mul(pHash(i, 23).sub(0.5).mul(Motion.peelRimJitter).add(1));
            const r = mix(rho, rim, k.mul(k));
            const er = ex.mul(cos(phi)).add(ey.mul(sin(phi)));
            const et = ex.negate().mul(sin(phi)).add(ey.mul(cos(phi)));
            const fate = pHash(i, 29);
            const orbit = fate.lessThan(Fate.orbit);
            const flier = orbit.not().and(fate.lessThan(Fate.flier));
            const a2 = max(0, age.sub(d1));
            const flat = scl.mul(s).toVar();
            const small = max(Color.peelSmallMin, min(Color.peelSmallMax, length(flat).mul(Color.peelSmallFactor)));
            const own = rgba.rgb.mul(Color.peelOwnLift).toVar();
            const height = pHash(i, 28).mul(Motion.peelNormalSpan).add(Motion.peelNormalBase);
            If(orbit, () => {
              const w = spin.mul(pHash(i, 25).mul(Motion.peelOrbitSpinSpan).add(Motion.peelOrbitSpinBase));
              const ph2 = phi.add(w.mul(a2));
              const wob = pHash(i, 32).sub(0.5).mul(Motion.peelOrbitWobJitter).add(1)
                .add(sin(a2.mul(pHash(i, 26).mul(Motion.peelOrbitWobFreqSpan).add(Motion.peelOrbitWobFreqBase))
                  .add(pHash(i, 27).mul(Motion.phaseTwoPi))).mul(Motion.peelOrbitWobAmp));
              const er2 = ex.mul(cos(ph2)).add(ey.mul(sin(ph2)));
              pos.assign(center.add(er2.mul(r.mul(wob))).add(normal.mul(height)));
              const flick = sin(t.mul(pHash(i, 30).mul(Color.peelOrbitFlickFreqSpan).add(Color.peelOrbitFlickFreqBase))
                .add(pHash(i, 31).mul(Motion.phaseTwoPi))).mul(0.5).add(0.5);
              const opened = clk.x.add(clk.y);
              const fade = portalPeelFade(opened.add(Time.peelOrbitFadeStart), opened.add(Time.peelOrbitFadeEnd), t);
              rgba.rgb.assign(mix(own, pEmber(flick.mul(Color.peelOrbitEmberFlick).add(Color.peelOrbitEmberBase)).mul(gain), k.mul(k)));
              rgba.a.assign(mix(rgba.a, flick.mul(Color.peelOrbitAlphaFlick).add(Color.peelOrbitAlphaBase), k).mul(fade));
              scl.assign(mix(flat, vec3(small.mul(flick.mul(Color.peelOrbitScaleFlick).add(Color.peelOrbitScaleBase))), k));
            }).Else(() => {
              const life = pHash(i, 24).mul(Time.peelFlightLifeSpan).add(Time.peelFlightLifeBase);
              const v = pHash(i, 25).mul(Motion.peelFlightTangentSpan).add(Motion.peelFlightTangentBase);
              const vel = et.mul(v).add(er.mul(pHash(i, 26).mul(Motion.peelFlightRadialSpan).add(Motion.peelFlightRadialBase)))
                .add(normal.mul(pHash(i, 27).mul(Motion.peelFlightNormalSpan).add(Motion.peelFlightNormalBase)));
              const ad = exp(a2.mul(-Motion.drag)).oneMinus().div(Motion.drag);
              pos.assign(center.add(er.mul(r)).add(normal.mul(height)).add(vel.mul(ad))
                .add(vec3(0, -1, 0).mul(Motion.gravity).mul(a2).mul(a2)));
              const u = a2.div(life);
              const heat = select(flier, smoothstep(Color.peelFlierHeatStart, 1, k),
                smoothstep(Color.peelBurnHeatStart, 1, k).mul(Color.peelBurnHeatScale));
              const ember = pEmber(clamp(u.mul(Color.peelFlightEmberAge).add(Color.peelFlightEmberBase), 0, 1))
                .mul(select(flier, gain, float(1)));
              rgba.rgb.assign(mix(own, ember, heat));
              rgba.a.mulAssign(select(flier, portalPeelFade(Color.peelFlierFadeStart, 1, u).mul(Color.peelFlierAlphaScale),
                portalPeelFade(d1.mul(Color.peelBurnFadeStart), d1.mul(Color.peelBurnFadeEnd), age)));
              scl.assign(mix(flat, vec3(small.mul(select(flier, float(1), float(Color.peelBurnScaleFactor)))), k.mul(k))
                .mul(clamp(u, 0, 1).mul(Color.peelFlightScaleFade).oneMinus()));
            });
          });
        });
      });
    });
  }

  // GLSL twin of portalPlaceSplat. Surface light precedes the peel.
  function portalPlaceSplat(i: Node, t: Node, clk: Node, rm: Node, gain: Node, cam: Node, center: Node,
    normal: Node, ex: Node, ey: Node, tear: Node, light: Node, fields: Fields) {
    const radius = pRadius(t, clk, rm);
    portalSurfaceLight(fields.pos, t, radius, rm, center, light, fields.rgba.rgb);
    If(tear.greaterThan(0), () => {
      portalPeelSplat(i, t, clk, rm, radius, gain, cam, center, normal, ex, ey, fields);
    });
    return fields;
  }
  return { portalRingSplat, portalPlaceSplat };
}
