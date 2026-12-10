# radix-room: synthetic Radix walkthrough fixture

Generated with `tools/new_scan.py` (Remotion + Radix engine) and `review/test/fixtures/make-synthetic-ply.py` for automated review-window tests.
`public/scene.ply` is a synthetic 3D Gaussian Splat room (floor, three walls, a pedestal, and a wall panel).
No `node_modules` is committed here; the review window and tests resolve `three` and `@sparkjsdev/radix` from `review/node_modules`.

## Two places and a portal clock

`src/scene.json` has two places, `hall` and `annex`, both on the same `public/scene.ply`, joined by one portal.
`PORTAL_KEYS` in `src/blocking.ts` has one clock: the ring ignites 1 s after the walker leaves the first stop
(`{ a: ["dep", 0], o: 1 }`) and the walk goes through it once the ring is open. Run the portal check from the project
root (it reads only `src/`, needs no export and writes nothing; the review window runs exactly this after a portal edit):

    node scripts/portalcheck.mts

It prints `PASS` and exits 0.

