import { portalPoseFromDef, portalRingCount } from "../portalMath.ts";
import * as pc from "playcanvas";
import type { FilmDef, FilmState, PortalLook } from "../track.ts";

// Keep PLY order for portal films so a source index identifies the same splat throughout the peel.
export async function loadCapture(app: pc.AppBase, name: string, url: string, keepOrder = false) {
  const asset = new pc.Asset(name, "gsplat", { url }, keepOrder ? { reorder: false } : undefined);
  app.assets.add(asset);
  await new Promise<void>((resolve, reject) => {
    asset.once("load", resolve);
    asset.once("error", (error: unknown) => reject(new Error(url + " did not load: " + error)));
    app.assets.load(asset);
  });
  return asset;
}

export async function buildPortal(app: pc.AppBase, device: pc.GraphicsDevice, film: FilmDef, look: PortalLook) {
  const portal = film.portals[0];
  const uniform = (name: string, value: unknown) => device.scope.resolve(name).setValue(value);
  const ids: number[] = [];
  const layers = app.scene.layers,
    first = layers.getLayerById(pc.LAYERID_WORLD)!,
    secondLayer = new pc.Layer({ name: "Second place" });
  layers.insert(secondLayer, layers.getTransparentIndex(first));
  const placeLayers = [first.id, secondLayer.id];
  const addSplat = async (name: string, url: string) => {
    const a = await loadCapture(app, name, url, true);
    const e = new pc.Entity(name);
    e.addComponent("gsplat", {
      asset: a,
      unified: true,
      layers: [placeLayers[ids.length]],
    });
    const matrix = new pc.Mat4().set(film.places[ids.length].matrix);
    e.setLocalPosition(matrix.getTranslation());
    e.setLocalRotation(new pc.Quat().setFromMat4(matrix));
    e.setLocalScale(matrix.getScale());
    ids.push(e.gsplat!.id);
    app.root.addChild(e);
    return a;
  };
  const captures = [];
  for (const place of film.places) captures.push(await addSplat(place.name, place.files[0]));
  // Seeds allocate stable source indices. Each frame supplies animated centers to the worker.
  const count = portalRingCount(look);
  const { C, EX: X, EY: Y, N } = portalPoseFromDef(portal);
  const props =
    "x y z rot_0 rot_1 rot_2 rot_3 scale_0 scale_1 scale_2 f_dc_0 f_dc_1 f_dc_2 opacity"
      .split(" ")
      .map((name) => {
        const storage = new Float32Array(count);
        if (name === "rot_0") storage.fill(1);
        if (name.startsWith("scale_")) storage.fill(-4.6);
        const axis = ["x", "y", "z"].indexOf(name);
        if (axis >= 0)
          for (let i = 0; i < count; i++) {
            const angle = i * 2.399963;
            storage[i] =
              C[axis] +
              portal.radius *
                (X[axis] * Math.cos(angle) + Y[axis] * Math.sin(angle));
          }
        return { name, type: "float", byteSize: 4, storage };
      });
  const ring = new pc.Asset("ring", "gsplat");
  ring.resource = new pc.GSplatResource(
    device,
    new pc.GSplatData([{ name: "vertex", count, properties: props }]),
  );
  ring.loaded = true;
  app.assets.add(ring);
  const node = new pc.Entity("ring");
  node.addComponent("gsplat", { asset: ring, unified: true });
  node.gsplat!.setWorkBufferModifier({
    glsl: `
    void modifySplatCenter(inout vec3 p){}
    void modifySplatRotationScale(vec3 a,vec3 b,inout vec4 q,inout vec3 s){}
    void modifySplatColor(vec3 p,inout vec4 c){c=vec4(float(splat.index%256u),float(splat.index/256u),0.,1.);}
  `,
  });
  app.root.addChild(node);
  let layerPlace = 0;
  uniform("pRingId", node.gsplat!.id);
  uniform("pC", C);
  uniform("pX", X);
  uniform("pY", Y);
  uniform("pN", N);
  uniform("pClock", [
    portal.clock.ignite,
    portal.clock.openS,
    portal.clock.close,
    portal.clock.closeS,
  ]);
  uniform("pRM", portal.radius);
  uniform("pGround", portal.ground);
  uniform("pGain", look.emberGain);

  const setFrame = (fs: FilmState, lens: number[]) => {
    if (layerPlace !== fs.place) {
      layers.remove(secondLayer);
      layers.insert(
        secondLayer,
        layers.getTransparentIndex(first) + (fs.place === 1 ? 1 : 0),
      );
      node.gsplat!.layers = [placeLayers[fs.place]];
      layerPlace = fs.place;
    }
    uniform("pNearId", ids[fs.place]);
    uniform("pTime", fs.t);
    uniform("pRadiusNow", fs.radius);
    uniform("pLens", lens);
    uniform("pSide", fs.place === portal.from ? 1 : -1);
  };
  uniform("pLight", look.light);
  return { captures, ring, placeLayers, setFrame };
}
