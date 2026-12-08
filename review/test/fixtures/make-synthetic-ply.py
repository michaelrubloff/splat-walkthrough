#!/usr/bin/env python3
"""Generate a small deterministic 3D Gaussian Splat binary PLY (floor, walls, subjects).

Standard library only. Writes standard 3DGS SH-0 binary_little_endian 1.0 PLY files
compatible with Radix, Spark, tools/new_scan.py, and review's PLY header parser.

Usage:
  python review/test/fixtures/make-synthetic-ply.py review/test/fixtures/radix-room/public/scene.ply
  python review/test/fixtures/make-synthetic-ply.py --preset minimal review/test/fixtures/spark-minimal/public/scene.ply
"""
from __future__ import annotations

import argparse
import math
import random
import struct
from pathlib import Path

SH_C0 = 0.28209479177387814
VERTEX_STRUCT = struct.Struct("<14f")
PROPERTIES = (
    "x",
    "y",
    "z",
    "f_dc_0",
    "f_dc_1",
    "f_dc_2",
    "opacity",
    "scale_0",
    "scale_1",
    "scale_2",
    "rot_0",
    "rot_1",
    "rot_2",
    "rot_3",
)


def rgb_to_dc(r: float, g: float, b: float) -> tuple[float, float, float]:
    return ((r - 0.5) / SH_C0, (g - 0.5) / SH_C0, (b - 0.5) / SH_C0)


def logit(p: float) -> float:
    return math.log(p / (1.0 - p))


def make_room_splats(density: float, seed: int) -> list[tuple[float, ...]]:
    """Build splats in world coordinates (right-handed, +Y up, floor at y=0, U=+X, V=+Z)."""
    rng = random.Random(seed)
    splats: list[tuple[float, ...]] = []
    op = logit(0.95)

    def add(
        x: float,
        y: float,
        z: float,
        rgb: tuple[float, float, float],
        sx: float,
        sy: float,
        sz: float,
    ) -> None:
        jit = (rng.random() - 0.5) * 0.03
        r = min(1.0, max(0.0, rgb[0] + jit))
        g = min(1.0, max(0.0, rgb[1] + jit))
        b = min(1.0, max(0.0, rgb[2] + jit))
        dc0, dc1, dc2 = rgb_to_dc(r, g, b)
        splats.append(
            (
                x,
                y,
                z,
                dc0,
                dc1,
                dc2,
                op,
                math.log(sx),
                math.log(sy),
                math.log(sz),
                1.0,
                0.0,
                0.0,
                0.0,
            )
        )

    def grid(lo: float, hi: float, step: float) -> list[float]:
        n = max(2, int(round((hi - lo) / step)) + 1)
        return [lo + (hi - lo) * i / (n - 1) for i in range(n)]

    step = 0.16 / math.sqrt(density)
    flat = step * 0.6
    thin = 0.015

    # Floor: x in [-1, 5], z in [-2, 2], y = 0 (subtle checkerboard)
    for x in grid(-1.0, 5.0, step):
        for z in grid(-2.0, 2.0, step):
            tile = (int(math.floor(x)) + int(math.floor(z))) & 1
            color = (0.52, 0.47, 0.40) if tile else (0.44, 0.40, 0.34)
            add(x, 0.0, z, color, flat, thin, flat)

    # Back wall (ahead at x = 5.0)
    for z in grid(-2.0, 2.0, step):
        for y in grid(0.05, 2.6, step):
            add(5.0, y, z, (0.78, 0.76, 0.72), thin, flat, flat)

    # Left wall (z = -2.0)
    for x in grid(-1.0, 5.0, step):
        for y in grid(0.05, 2.6, step):
            add(x, y, -2.0, (0.64, 0.69, 0.74), flat, flat, thin)

    # Right wall (z = 2.0)
    for x in grid(-1.0, 5.0, step):
        for y in grid(0.05, 2.6, step):
            add(x, y, 2.0, (0.74, 0.68, 0.60), flat, flat, thin)

    # Subject 1 ("ahead"): pedestal at (4.0, 0..1.6, 0.0)
    pillar_step = step * 0.75
    for y in grid(0.05, 1.6, pillar_step):
        for k in range(max(4, int(round(8 * math.sqrt(density))))):
            ang = 2.0 * math.pi * k / max(4, int(round(8 * math.sqrt(density))))
            px = 4.0 + 0.22 * math.cos(ang)
            pz = 0.0 + 0.22 * math.sin(ang)
            color = (0.82, 0.34, 0.22) if y > 1.25 else (0.30, 0.33, 0.38)
            add(px, y, pz, color, 0.06, 0.06, 0.06)

    # Subject 2 ("frame"): framed panel on the left wall around (2.4, 1.4, -1.94)
    for x in grid(1.9, 2.9, pillar_step):
        for y in grid(1.0, 1.8, pillar_step):
            border = x in (1.9, 2.9) or y in (1.0, 1.8)
            color = (0.18, 0.16, 0.14) if border else (0.24, 0.56, 0.62)
            add(x, y, -1.94, color, 0.05, 0.05, thin)

    return splats


def write_ply(out_path: Path, splats: list[tuple[float, ...]]) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    header_lines = [
        "ply",
        "format binary_little_endian 1.0",
        "comment synthetic room splat for automated tests",
        f"element vertex {len(splats)}",
        *(f"property float {prop}" for prop in PROPERTIES),
        "end_header",
        "",
    ]
    header = "\n".join(header_lines).encode("ascii")
    with out_path.open("wb") as fh:
        fh.write(header)
        for splat in splats:
            fh.write(VERTEX_STRUCT.pack(*splat))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="Output .ply path")
    parser.add_argument(
        "--preset",
        choices=("room", "minimal"),
        default="room",
        help="room (~2500 splats, ~140 KB) or minimal (~250 splats, ~15 KB)",
    )
    parser.add_argument("--seed", type=int, default=42, help="Deterministic RNG seed")
    args = parser.parse_args()

    density = 1.0 if args.preset == "room" else 0.1
    splats = make_room_splats(density=density, seed=args.seed)
    write_ply(args.output, splats)
    size = args.output.stat().st_size
    print(f"wrote {args.output} ({len(splats)} splats, {size} bytes)")


if __name__ == "__main__":
    main()
