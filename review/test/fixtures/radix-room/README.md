# radix-room: synthetic Radix walkthrough fixture

Generated with `tools/new_scan.py` (Remotion + Radix engine) and `review/test/fixtures/make-synthetic-ply.py` for automated review-window tests.
`public/scene.ply` is a synthetic 3D Gaussian Splat room (floor, three walls, a pedestal, and a wall panel).
No `node_modules` is committed here; the review window and tests resolve `three` and `@sparkjsdev/radix` from `review/node_modules`.
