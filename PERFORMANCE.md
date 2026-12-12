# Efficiency changes

The request workflow starts at review/mcp/instructions.md rather than the full review README. The core still
routes rendering and delivery to their required lessons; no review gate or image inspection was removed.

Survey setup and inspection are reported by tools/survey_status.py in a generated project. It does not read
multi-GB captures. Coverage is bound to the scene, views and capture stat identities (including sky/other-place
PLYs in public/). Changes invalidate it. An exclusive lock prevents simultaneous writers from losing reviews.
The manifest records inspection, not an automatic people detection result or permission to show people.

Before rendering a fix, tools/fixplan.py chooses full, prefix or manual comparison using the exported timelines
and every expected edit window. It prints argument lists and executes nothing. Prefix outputs use a fresh
scratch directory and ffmpeg refuses to overwrite files. The full candidate still gets its own audio check.

PlayCanvas graphics contact sheets reuse an exported track and launch once per graphics state for multiple
selected frames. Sparse tracks preserve the original frame inputs and their requested order. A regression test
checks the association between five requested frames and their images with one export and two render launches,
instead of five launches. Time estimates stay unchanged until measured on real captures.

HyperFrames and PlayCanvas accept --profile <json>. HyperFrames profiling requires one worker and records
real-clock page preparation/update/render intervals; PlayCanvas also records build, readback, backpressure
and encoder-flush timing. tools/profile_report.py summarizes logs without confusing frame intervals with
capture-only costs. These timings overlap and must not be added. Profiling itself adds overhead.

Radix graphics accept profileGfx=true in debug options/props, with per-piece lighting-probe wall time,
synchronous build/update elapsed time, and first/warm aggregates. This cannot identify a piece's GPU draw cost
by itself. Graphics without a screen also skip repeated per-frame filtering and Promise.all allocation in prepare.

## Validation and limits

Astra 6.2 reviewed the implementation and rechecked corrections to capture invalidation, comparison output
paths, ledger serialization, probe labels, short-run aggregates and multiworker profiling. The final review found
no remaining source blocker. Its conclusion does not establish GPU parity or performance savings.

All 32 core test files passed individually (621 tests, 1 skipped), including 255 graphics/fitting/screen/profile tests.
Review tests and TypeScript checks passed.
The new Python helper tests and skill-gate tests passed. The full Python suite's process-tree timeout test fails
in this Windows sandbox; the same failure was reproduced with the original a9c62f4 implementation.
A synthetic PlayCanvas render was attempted, but esbuild failed before browser startup because a parent
directory is inaccessible in this sandbox. No real GPU parity, throughput improvement or new model-token
benchmark is claimed. Run those measurements on a machine/session with the required filesystem access before
merging or releasing the renderer changes.

## Follow-up measurements

1. Replay the original arrow/dissolve pair on Astra 6.2, with the same harness and model settings. Record uncached
   input, output, cached input, requests, wall time, cost and correct verification/closure of both notes separately.
2. Replay survey and both same-duration/duration-changing fixes. Keep survey coverage and all quality gates.
3. Render the same sparse PC proof frames individually and batched; compare decoded PNG pixels and changed-pixel
   counts. Measure cold and warm runs, not synthetic subprocess timing alone.
4. Profile a fixed clip and signage set, then compare unprofiled throughput and first-seek latency. Preserve
   approved frame outputs before accepting any further renderer or shader optimization.
