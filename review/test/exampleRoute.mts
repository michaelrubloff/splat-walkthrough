export const starter = {
  starterScene: true,
  project: { name: "new scan", engine: "unknown" as const },
  move: "walk" as const,
  route: { curve: "catmull-rom-centripetal" as const, waypoints: [
    { x: 23, z: 7, u: 0, v: 0, dwell: 2 },
    { x: 23, z: 9, u: 2, v: 0, dwell: 2, speed: 0.5 },
  ] },
  subjects: [{ name: "ahead", u: 4, v: 0, x: 23, z: 11, y: 1.5 }],
  values: { looks: [{ target: "ahead", o: 0, dur: 0.01 }] },
};
