"""Copy a standard 3DGS PLY and add a small white disk of floating splats in its YZ plane.

Set --center in capture coordinates on the camera side of a colored surface.
Set --radius in the capture's units. The output must be a new file.
"""
import argparse
from pathlib import Path
import re
import shutil
import tempfile
import os

import numpy as np


def add_fault(source, output, center, radius):
    if radius <= 0 or not np.isfinite([*center, radius]).all():
        raise ValueError("Choose finite coordinates and a positive radius.")
    with source.open("rb") as src:
        header = bytearray()
        while len(header) < 1024 * 1024:
            line = src.readline(65536)
            if not line:
                break
            header.extend(line)
            if line.strip() == b"end_header":
                break
        lines = bytes(header).splitlines()
        if (lines[:2] != [b"ply", b"format binary_little_endian 1.0"] or lines[-1:] != [b"end_header"]
                or sum(s.startswith(b"element ") for s in lines) != 1):
            raise ValueError("Expected a binary little-endian, vertex-only PLY.")
        count = int(next(s.split()[2] for s in lines if s.startswith(b"element vertex ")))
        properties = [s.split() for s in lines if s.startswith(b"property ")]
        if any(len(p) != 3 or p[1] not in (b"float", b"float32") for p in properties):
            raise ValueError("Each vertex property must be float32.")
        names = [p[2].decode("ascii") for p in properties]
        if source.stat().st_size != len(header) + 4 * count * len(names):
            raise ValueError("Vertex count and file length disagree.")
        grid = np.linspace(-1, 1, 31)
        y, z = np.meshgrid(grid, grid)
        disk = y**2 + z**2 <= 1
        rows = np.zeros((int(disk.sum()), len(names)), dtype="<f4")
        for name, values in {"x": center[0], "y": center[1] + y[disk] * radius,
                             "z": center[2] + z[disk] * radius, "opacity": 4, "rot_0": 1}.items():
            rows[:, names.index(name)] = values
        for index in range(3):
            rows[:, names.index(f"scale_{index}")] = np.log(radius / 18)
            rows[:, names.index(f"f_dc_{index}")] = (1.2 - 0.5) / 0.2820948
        new_header = re.sub(rb"(?m)^element vertex \d+", f"element vertex {count + len(rows)}".encode(), header)
        with tempfile.NamedTemporaryFile(dir=output.parent, delete=False) as f:
            tmp = Path(f.name)
        try:
            with tmp.open("wb") as dst:
                dst.write(new_header)
                shutil.copyfileobj(src, dst)
                dst.write(rows.tobytes())
            # Publish exclusively, including when the destination already hard-links the input.
            os.link(tmp, output)
        finally:
            tmp.unlink(missing_ok=True)
    return len(rows)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--center", type=float, nargs=3, default=[2, 1.65, 0], metavar=("X", "Y", "Z"))
    parser.add_argument("--radius", type=float, default=.075)
    args = parser.parse_args()
    try:
        added = add_fault(args.source, args.output, args.center, args.radius)
    except (OSError, ValueError, StopIteration) as exc:
        parser.exit(1, f"Could not create a faulty copy: {exc}\n")
    print(f"Added {added} bright floaters to {args.output}.")
