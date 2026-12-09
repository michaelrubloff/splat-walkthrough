// These shapes exist so the type check passes; they are not the project's real files.
// Project-generated JSON modules imported by core/src/room.ts, core/src/places.ts and core/src/motion.ts
// live inside each project folder, not in core/src/.
declare module "*/package.json" {
  const pkg: { name: string };
  export default pkg;
}

declare module "*/scene.json" {
  const scene: {
    scale: number;
    flipX: boolean;
    rot: number[];
    floor: number;
    room: { C: number[]; A: number[]; N: number[] };
    [key: string]: unknown;
  };
  export default scene;
}

declare module "*/generated/floor.json" {
  const floor: { res: number; x0: number; z0: number; nx: number; nz: number; h: (number | null)[] };
  export default floor;
}

declare module "*/generated/floors.json" {
  const floors: unknown[];
  export default floors;
}

declare module "*/generated/afdepth.json" {
  const af: { fps: number; frames: number; checksum: number; depth: number[] };
  export default af;
}
