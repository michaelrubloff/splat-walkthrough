import type { FilmDoc, Vec3 } from "../film-types.ts";
export interface StudioApi {
  film(): FilmDoc;
  frame(): number;
  seek(frame: number): void;
  loop(lo: number, hi: number): void;
  pick(callback: (point: Vec3)=>void): void;
  selection(): {loop: [number, number] | null; point: Vec3 | null};
  state(): any;
  call(action: string, args?: object): Promise<any>;
  message(text: string): void;
}
