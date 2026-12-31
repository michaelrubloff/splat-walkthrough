import { createEngine, disposeEngine, renderFrame, type RadixEngine } from "@project/phone.ts";
import { scanUrl } from "../api.ts";
import type { FilmDoc } from "../../film-types.ts";
import { createPortalFx } from "../../../../core/src/portalFx.ts";
import { aperture, clock, destination, ring, sample, starters, validate, type Source, type Settings } from "./model.ts";
import { readout } from "./readout.ts";

export async function preview(host: HTMLElement, doc: FilmDoc, s: Source, workers?: {url:string; count:number}) {
  if (!createEngine) throw Error("Open this walk with the Radix engine.");
  const film = structuredClone(s.film);
  film.aperture = aperture(starters(s)[0]);
  // Keep the glow pass allocated so switching away from a bare rim needs no renderer rebuild.
  film.look!.glow = Math.max(film.look!.glow,0.01);
  const [w,h] = s.track.size ?? [1080,1920];
  const pixels = (n: number) => Math.round(n*720/Math.max(w,h)/2)*2;
  const e = await createEngine({host, width:pixels(w), height:pixels(h), plyUrl:scanUrl("scene.ply"),
    fileUrl:scanUrl, scanWorkers:workers, film, cam:s.track.camera, scene:s.track.scene,
    background:doc.background ?? undefined}) as RadixEngine;
  if (!e.portals) { disposeEngine?.(e); throw Error("This engine cannot preview doorways."); }
  const portals=e.portals;
  const sensor=readout(s);
  let key="";
  return {
    gpu:e.gpu, close:()=>disposeEngine?.(e),
    async draw(d:Settings,i:number) {
      validate(d,s.duration);
      const input=sensor(d,sample(s,d,i));
      const layout=destination(s,d);
      const look=ring(s,d);
      const next=JSON.stringify([layout,{...look,glow:0},d.shape,d.material,d.opacity,d.width,d.height,d.corners]);
      film.portals[0].clock=clock(d);
      film.aperture=aperture(d);
      film.look=look;
      if (next!==key) {
        film.places[1].matrix=layout;
        for (const entry of e.layers[1]) {
          if (entry.kind==="effect") continue;
          entry.matrix.fromArray(layout);
          const world = entry.object.matrixWorld;
          if (world && typeof world !== "function") world.fromArray(layout);
        }
        const fx=createPortalFx(film,d);
        const keep=fx.clip("keepThrough"), drop=fx.clip("dropThrough");
        portals.fx=fx;
        portals.far.covModifier=p=>e.dof.covModifier(keep(p));
        portals.drop=p=>e.dof.covModifier(drop(p));
        key=next;
      }
      await renderFrame(e,input,"final");
    },
  };
}
