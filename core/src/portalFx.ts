import { Matrix4, Vector3, Vector4, type Camera } from "three/webgpu";
import { GpuSplats, TSL, type AnySplatObject, type CovSplatModifier, type SplatGeneratorContext, type TslNode } from "@sparkjsdev/radix";
import type { PlaceObject } from "./phone.ts";
import { createPortalShaders } from "./portal.tsl.ts";
import { PORTAL_TIMING, portalPoseFromDef, portalRingCount, type Vec3Tuple } from "./portalMath.ts";
import type { Aperture, FilmDef, FilmState } from "./track.ts";

export type PortalPass = { place: number; blendPlace?: number; cut: "none" | "keepThrough" | "dropThrough" };

// Signed distances give the fraction of the segment from the lens to the plane.
// Centers on the plane stay in the near pass. The circumference belongs to the disc.
export function discSide(lens: Vec3Tuple, splat: Vec3Tuple, center: Vec3Tuple, normal: Vec3Tuple, radius: number):
  "through" | "outside" | "front" {
  const distance = (p: Vec3Tuple) => (p[0] - center[0]) * normal[0] + (p[1] - center[1]) * normal[1] + (p[2] - center[2]) * normal[2];
  const a = distance(lens), b = distance(splat);
  if (a * b >= 0) return "front";
  const u = a / (a - b);
  const x = lens[0] - center[0] + u * (splat[0] - lens[0]);
  const y = lens[1] - center[1] + u * (splat[1] - lens[1]);
  const z = lens[2] - center[2] + u * (splat[2] - lens[2]);
  return x * x + y * y + z * z <= radius * radius ? "through" : "outside";
}

export function portalPasses(film: FilmDef, fs: FilmState): PortalPass[] {
  const p = film.portals[fs.portal];
  if (!p || !film.places[fs.place]) throw new Error(`invalid portal ${fs.portal} or place ${fs.place} in frame state`);
  if (fs.morph !== undefined) return [{ place: fs.place, blendPlace: fs.place === p.from ? p.to : p.from, cut: "none" }];
  if (p.morphOnly) return [{ place: fs.place, cut: "none" }];
  const facing = (fs.place === p.from && fs.planeDist > 0) || (fs.place === p.to && fs.planeDist < 0);
  if (!facing || fs.radius < PORTAL_TIMING.openRadius) return [{ place: fs.place, cut: "none" }];
  return [{ place: fs.place === p.from ? p.to : p.from, cut: "keepThrough" }, { place: fs.place, cut: "dropThrough" }];
}

function circularPortal(film: FilmDef, onRim?: (p: TslNode) => TslNode) {
  const { float, int, uniform, vec3, vec4, mat4, dot, If } = TSL;
  const look = film.look;
  const shaders = look && createPortalShaders(look,onRim);
  const poses = film.portals.map(portalPoseFromDef);
  const t = uniform(0), clk = uniform(new Vector4()), rm = uniform(1);
  const sign = uniform(1), ground = uniform(0), peelPlace = uniform(-1);
  const cam = uniform(new Vector3()), center = uniform(new Vector3()), normal = uniform(new Vector3());
  const ex = uniform(new Vector3()), ey = uniform(new Vector3());
  const viewCenter = uniform(new Vector3()), face = uniform(new Vector3()), radius = uniform(0);
  const gain = float(look?.emberGain ?? 1), light = float(look?.light ?? 0);
  const ringMatrix = new Matrix4();
  const sparks = look && shaders ? {
    generator: { generateSplat(index: TslNode) {
      const fields = shaders.portalRingSplat(int(index), t, clk, rm, sign, gain, ground);
      return GpuSplats.Splat(fields.pos, fields.scl, vec4(0, 0, 0, 1), fields.rgba.rgb, fields.rgba.a, index);
    } },
    count: portalRingCount(look), matrixWorld: ringMatrix,
  } : undefined;
  let ringVisible = false;
  let lighting = false;
  const wrapped = new WeakMap<AnySplatObject, AnySplatObject>();
  const readers = new WeakMap<PlaceObject, WeakMap<AnySplatObject["generator"], AnySplatObject["generator"]>>();

  function update(fs: FilmState, camera: Camera) {
    const p = film.portals[fs.portal];
    if (p.morphOnly || fs.morph !== undefined) {
      ringVisible = lighting = false;
      peelPlace.value = -1;
      return;
    }
    const pose = poses[fs.portal];
    camera.updateWorldMatrix(true, false);
    cam.value.setFromMatrixPosition(camera.matrixWorld);
    center.value.fromArray(pose.C);
    normal.value.fromArray(pose.N);
    ex.value.fromArray(pose.EX);
    ey.value.fromArray(pose.EY);
    sign.value = fs.place === p.from ? 1 : -1;
    viewCenter.value.copy(center.value).applyMatrix4(camera.matrixWorldInverse);
    face.value.copy(normal.value).transformDirection(camera.matrixWorldInverse).multiplyScalar(sign.value);
    radius.value = fs.radius;
    t.value = fs.t;
    const c = p.clock;
    clk.value.set(c.ignite, c.openS, c.close, c.closeS);
    rm.value = p.radius;
    ground.value = p.ground;
    ringMatrix.fromArray(p.matrix);
    peelPlace.value = look?.peel && fs.place === p.from && fs.t > c.ignite ? p.from : -1;
    lighting = !!look?.light && fs.radius > PORTAL_TIMING.minRadius;
    ringVisible = fs.t > c.ignite - PORTAL_TIMING.sparkBirthLead && fs.t < c.close + c.closeS + PORTAL_TIMING.sparkTailMax;
  }

  // Wrap the frame's selected reader. Its remap, SH and any film effects run first.
  function objectFor(entry: PlaceObject): AnySplatObject {
    const source = entry.object;
    const placeSplat = shaders?.portalPlaceSplat;
    if (!placeSplat || (entry.kind !== "capture" && entry.kind !== "added") || (!lighting && peelPlace.value !== entry.place)) return source;
    const cached = wrapped.get(source);
    if (cached) return cached;
    // A volumetric pattern can select several draw counts for the same generator and place matrix.
    // Keep its portal shader when the instance count changes.
    let byGenerator = readers.get(entry);
    if (!byGenerator) readers.set(entry, byGenerator = new WeakMap());
    const reader = byGenerator.get(source.generator);
    if (reader) {
      const modified = { ...source, generator: reader };
      wrapped.set(source, modified);
      return modified;
    }
    const world = mat4(entry.matrix), local = mat4(entry.matrix.clone().invert());
    const scale = entry.matrix.getMaxScaleOnAxis();
    const tear = peelPlace.equal(float(entry.place)).select(float(1), float(0));
    const generator = {
      bind: source.generator.bind,
      generateSplat(index: TslNode, context?: SplatGeneratorContext) {
        const s = GpuSplats.splatOf(source.generator, index, context).toVar();
        const origin = world.mul(vec4(s.get("center"), 1)).xyz.toVar();
        const scales = s.get("scales").mul(scale).toVar();
        const fields = placeSplat(s.get("index"), t, clk, rm, gain, cam, center, normal, ex, ey, tear, light, {
          pos: vec3(origin).toVar(), scl: vec3(scales).toVar(), rgba: vec4(s.get("rgb"), s.get("opacity")).toVar(),
        });
        If(tear.greaterThan(0), () => {
          s.get("center").addAssign(local.mul(vec4(fields.pos.sub(origin), 0)).xyz);
          s.get("scales").addAssign(fields.scl.sub(scales).div(scale));
        });
        s.get("rgb").assign(fields.rgba.rgb);
        s.get("opacity").assign(fields.rgba.a);
        return s;
      },
    };
    const modified = { ...source, generator };
    byGenerator.set(source.generator, generator);
    wrapped.set(source, modified);
    return modified;
  }

  function clip(cut: "keepThrough" | "dropThrough"): CovSplatModifier {
    return s => {
      const out = s.toVar();
      // discSide in view space, with the lens at the origin and the active face toward it.
      const a = dot(viewCenter, face).negate();
      const b = dot(s.get("center").sub(viewCenter), face);
      const through = TSL.bool(false).toVar();
      If(a.greaterThan(0).and(b.lessThan(0)), () => {
        const hit = s.get("center").mul(a.div(a.sub(b))).sub(viewCenter);
        through.assign(dot(hit, hit).lessThanEqual(radius.mul(radius)));
      });
      If(cut === "keepThrough" ? through.not() : through, () => { out.get("opacity").assign(0); });
      return out;
    };
  }
  return { update, objectFor, clip, get ring() { return ringVisible ? sparks : undefined; } };
}

type Node = TslNode;
// Homogeneous distance in portal-plane coordinates. The rim and both sides of the cut use the same contour.
function distance(x: Node, y: Node, d: Aperture) {
  const {abs, max, pow, length, vec2, float} = TSL;
  if (d.shape === "Circle") return length(vec2(x,y));
  const a = abs(x.div(d.width)), b = abs(y.div(d.height));
  if (d.shape === "Arch") return y.greaterThan(0).select(length(vec2(a,b)),max(a,b));
  if (d.shape === "Rectangle") return max(a,b);
  return pow(pow(a,d.corners).add(pow(b,d.corners)),float(1/d.corners));
}

/** An optional single doorway. Project capture centers and deform the ring with the same contour in Review and Final. */
export function createPortalFx(film: FilmDef, d = film.aperture): ReturnType<typeof circularPortal> {
  if (!d) return circularPortal(film);
  const {uniform,dot,If,length,max,sin,vec3} = TSL;
  const base = circularPortal(film,d.shape==="Circle" ? undefined : p => {
    const scale = length(p.xy).div(max(distance(p.x,p.y,d),0.00001));
    return vec3(p.xy.mul(scale),p.z);
  });
  const axis = () => uniform(new Vector3());
  const origin = axis(), normal = axis(), right = axis(), up = axis(), radius = uniform(0), time = uniform(0);
  const m = film.portals[0].matrix;
  const ripple = d.material === "Ripple", glass = d.material === "Glass";
  const cut: typeof base.clip = side => {
    if (d.shape==="Circle" && !glass && !ripple) return base.clip(side);
    const project: CovSplatModifier = s => {
      const out = s.toVar();
      const point = s.get("center"), a = dot(origin,normal), z = dot(point,normal);
      const through = TSL.bool(false).toVar();
      If(z.sub(a).mul(a).greaterThan(0), () => {
        const hit = point.mul(a.div(z)).sub(origin);
        const x = dot(hit,right), y = dot(hit,up);
        const rho = distance(x,y,d);
        through.assign(rho.lessThanEqual(radius));
        if (side === "keepThrough" && (glass || ripple)) {
          // Refract destination splats in the open portion. Fade before crossing to keep the view continuous.
          const u = rho.div(max(radius,0.001)).clamp(0,1);
          const fade = TSL.smoothstep(0.1,1.3,TSL.abs(a)).mul(u.oneMinus()).mul(d.opacity);
          const amount = ripple ? sin(u.mul(25).sub(time.mul(6))).mul(0.095) : TSL.float(0.14);
          const delta = right.mul(x).add(up.mul(y)).mul(fade).mul(amount).mul(z.div(a));
          out.get("center").addAssign(delta);
        }
      });
      If(side==="keepThrough" ? through.not() : through, () => { out.get("opacity").assign(0); });
      return out;
    };
    return project;
  };
  let shaped: typeof base.ring;
  return {
    clip:cut, objectFor:base.objectFor,
    update(fs: FilmState, camera: Camera) {
      base.update(fs,camera);
      time.value=fs.t; radius.value=fs.radius;
      const view=camera.matrixWorldInverse;
      origin.value.fromArray(m,12).applyMatrix4(view);
      normal.value.fromArray(m,8).transformDirection(view);
      right.value.fromArray(m,0).transformDirection(view);
      up.value.fromArray(m,4).transformDirection(view);
    },
    get ring() {
      const src = base.ring;
      if (!src || d.material==="Seamless" || !d.opacity) return;
      if (d.opacity===1 && !glass && !ripple) return src;
      return shaped ??= {...src,generator:{generateSplat(index: Node) {
        const splat = GpuSplats.splatOf(src.generator,index).toVar();
        splat.get("opacity").mulAssign(d.opacity*(glass?0.17:ripple?0.32:1));
        return splat;
      }}};
    },
  };
}
