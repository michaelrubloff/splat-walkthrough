import json
import math
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np


ROOT = Path(__file__).resolve().parents[2]
SCENE_PY = ROOT / "core/tools/scene.py"
ROADSURFACE_PY = ROOT / "core/tools/roadsurface.py"
SH_C0 = 0.2820948

PROPS = (
    "x", "y", "z",
    "f_dc_0", "f_dc_1", "f_dc_2",
    "opacity",
    "scale_0", "scale_1", "scale_2",
    "rot_0", "rot_1", "rot_2", "rot_3",
)


def write_ply(path, xyz, rgb, opacity=0.9, scales=None):
    xyz = np.asarray(xyz, dtype=np.float32)
    rgb = np.asarray(rgb, dtype=np.float32)
    n = len(xyz)
    op = np.broadcast_to(np.asarray(opacity, dtype=np.float32), (n,))

    data = np.zeros((n, len(PROPS)), dtype=np.float32)
    data[:, 0:3] = xyz
    data[:, 3:6] = (rgb - 0.5) / SH_C0
    op_clipped = np.clip(op, 1e-5, 1.0 - 1e-5)
    data[:, 6] = np.log(op_clipped / (1.0 - op_clipped))
    if scales is None:
        data[:, 7:10] = np.array([-3.0, -4.5, -3.0], dtype=np.float32)
    else:
        data[:, 7:10] = np.asarray(scales, dtype=np.float32)
    data[:, 10] = 1.0

    header = (
        "ply\n"
        "format binary_little_endian 1.0\n"
        f"element vertex {n}\n"
        + "".join(f"property float {p}\n" for p in PROPS)
        + "end_header\n"
    ).encode("ascii")
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "wb") as f:
        f.write(header)
        f.write(data.tobytes())


def sample_scalar(grid, key, u, v):
    """Bilinear sample of a scalar field from a roadsurface JSON payload."""
    ou, ov = grid["origin"]
    au, av = grid["along"]
    cu, cv = grid["across"]
    step = grid["step"]
    ns = grid["ns"]
    nd = grid["nd"]
    arr = grid[key]

    du = u - ou
    dv = v - ov
    fs = min(ns - 1.0, max(0.0, (du * au + dv * av) / step))
    fd = min(nd - 1.0, max(0.0, (du * cu + dv * cv) / step))
    i0 = min(int(math.floor(fs)), ns - 2)
    j0 = min(int(math.floor(fd)), nd - 2)
    ts = fs - i0
    td = fd - j0
    k00 = j0 * ns + i0
    k10 = k00 + 1
    k01 = k00 + ns
    k11 = k01 + 1
    return (
        (1.0 - ts) * (1.0 - td) * arr[k00]
        + ts * (1.0 - td) * arr[k10]
        + (1.0 - ts) * td * arr[k01]
        + ts * td * arr[k11]
    )


def sample_rgb(grid, key, u, v):
    """Bilinear sample of an interleaved RGB field from a roadsurface JSON payload."""
    ou, ov = grid["origin"]
    au, av = grid["along"]
    cu, cv = grid["across"]
    step = grid["step"]
    ns = grid["ns"]
    nd = grid["nd"]
    arr = grid[key]

    du = u - ou
    dv = v - ov
    fs = min(ns - 1.0, max(0.0, (du * au + dv * av) / step))
    fd = min(nd - 1.0, max(0.0, (du * cu + dv * cv) / step))
    i0 = min(int(math.floor(fs)), ns - 2)
    j0 = min(int(math.floor(fd)), nd - 2)
    ts = fs - i0
    td = fd - j0
    k00 = 3 * (j0 * ns + i0)
    k10 = k00 + 3
    k01 = k00 + 3 * ns
    k11 = k01 + 3
    w00 = (1.0 - ts) * (1.0 - td)
    w10 = ts * (1.0 - td)
    w01 = (1.0 - ts) * td
    w11 = ts * td
    return [
        arr[k00 + c] * w00 + arr[k10 + c] * w10 + arr[k01 + c] * w01 + arr[k11 + c] * w11
        for c in range(3)
    ]


def grid_points(u_min, u_max, v_min, v_max, spacing=0.05, rng=None, jitter=0.01):
    """Dense jittered ground lattice in (u, v) meters."""
    r = rng if rng is not None else np.random.default_rng(0)
    us = np.arange(u_min, u_max + 1e-9, spacing)
    vs = np.arange(v_min, v_max + 1e-9, spacing)
    uu, vv = np.meshgrid(us, vs)
    u = uu.ravel() + r.uniform(-jitter, jitter, uu.size)
    v = vv.ravel() + r.uniform(-jitter, jitter, vv.size)
    return u, v


class RoadSurfaceTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.proj = Path(temp.name)
        (self.proj / "tools").mkdir()
        (self.proj / "src").mkdir()
        shutil.copy2(SCENE_PY, self.proj / "tools/scene.py")
        shutil.copy2(SCENE_PY.with_name("stairs.py"), self.proj / "tools/stairs.py")
        self.assertTrue(ROADSURFACE_PY.exists(), f"missing {ROADSURFACE_PY}")
        shutil.copy2(ROADSURFACE_PY, self.proj / "tools/roadsurface.py")

    def write_scene(self, ply_rel="public/scene.ply", extra=None):
        cfg = {
            "ply": ply_rel,
            "scale": 1.0,
            "flipX": False,
            "rot": [0.0, 0.0, 0.0],
            "floor": 0.0,
            "room": {"C": [0.0, 0.0], "A": [1.0, 0.0], "N": [0.0, 1.0]},
        }
        if extra:
            cfg.update(extra)
        (self.proj / "src/scene.json").write_text(json.dumps(cfg, indent=2) + "\n", encoding="utf-8")

    def run_roadsurface(self, *args, check=True):
        result = subprocess.run(
            [sys.executable, "-I", "tools/roadsurface.py", *args],
            cwd=self.proj,
            capture_output=True,
            text=True,
            timeout=8,
        )
        if check:
            self.assertEqual(result.returncode, 0, f"stderr:\n{result.stderr}\nstdout:\n{result.stdout}")
        return result

    def test_slab_excludes_table_and_floor_peak_beats_in_slab_seat(self):
        u, v = grid_points(-1, 4, -1.5, 1.5)
        floor_y = 0.012
        # Some floor is visible through the table, with a fully occluded patch in the middle.
        visible = np.hypot(u - 1.0, v) > 0.38
        floor = np.column_stack([u[visible], np.full(visible.sum(), floor_y), v[visible]])
        tu, tv = grid_points(0.4, 1.6, -0.7, 0.7, spacing=0.022)
        table = np.column_stack([tu, np.full_like(tu, 0.75), tv])
        seat = np.column_stack([tu + 1.4, np.full_like(tu, 0.40), tv])
        xyz = np.vstack([floor, table, seat])
        write_ply(self.proj / "public/scene.ply", xyz, np.full_like(xyz, 0.4))
        self.write_scene()

        res = self.run_roadsurface("0,0", "3,0", "--half", "0.7", "--name", "table")
        data = json.loads((self.proj / "src/generated/paint_table.json").read_bytes())
        for key in ("hMed", "hTop"):
            self.assertLessEqual(np.max(np.abs(np.array(data[key]) - floor_y)), 0.005, key)
        self.assertEqual(data["holes"], [])
        self.assertRegex(res.stdout, r"filled h:[1-9]\d*")

    def check_unoccluded_floor(self, floor_y, layer_offset, mapped=False):
        u, v = grid_points(-0.4, 1.4, -0.8, 0.8, spacing=0.06)
        du, dv = grid_points(-0.4, 1.4, -0.8, 0.8, spacing=0.02)
        floor = np.column_stack((u, np.full_like(u, floor_y), v))
        dense = np.column_stack((du, np.full_like(du, floor_y + layer_offset), dv))
        xyz = np.vstack((floor, dense))
        write_ply(self.proj / "public/scene.ply", xyz, np.full_like(xyz, 0.4))
        self.write_scene()
        generated = self.proj / "src/generated"
        if mapped:
            generated.mkdir()
            grid = {"x0": -1, "z0": -1, "res": 3, "nx": 1, "nz": 1, "h": [floor_y]}
            (generated / "floor.json").write_text(json.dumps(grid), encoding="utf-8")

        result = self.run_roadsurface("0,0", "1,0", "--pad", "0", "--half", "0.3", "--name", "layers")
        data = json.loads((generated / "paint_layers.json").read_bytes())
        for key in ("hMed", "hTop"):
            self.assertLessEqual(np.max(abs(np.array(data[key]) - floor_y)), 0.005, key)
        self.assertIn("filled h:0 ", result.stdout)

    def test_unoccluded_floor_under_denser_in_slab_layer(self):
        self.check_unoccluded_floor(0.012, 0.30)

    def test_glossy_floor_above_denser_reflection_without_map(self):
        self.check_unoccluded_floor(0.012, -0.20)

    def test_glossy_floor_above_denser_reflection_with_raised_map(self):
        # The reflection is nearer world zero, so only the local map identifies the floor.
        self.check_unoccluded_floor(0.32, -0.20, mapped=True)

    def test_slab_rejects_invalid_bounds(self):
        self.write_scene()
        for bounds, reason in (("0,0", "LO < HI"), ("1,0", "LO < HI"), ("0,1,2", "expects LO,HI"),
                               ("nan,0.4", "finite")):
            with self.subTest(bounds=bounds):
                result = self.run_roadsurface("0,0", "1,0", "--name", "bad", "--slab", bounds, check=False)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("--slab", result.stderr)
                self.assertIn(reason, result.stderr)

    def test_null_and_outside_floor_map_cells_use_zero(self):
        u, v = grid_points(-0.4, 3, -0.45, 0.45)
        # Floor and raised returns coexist, so the measured height reveals which datum was used.
        levels = [np.column_stack((u, np.full_like(u, h), v)) for h in (0.01, 0.81)]
        xyz = np.vstack(levels)
        write_ply(self.proj / "public/scene.ply", xyz, np.full_like(xyz, 0.4))
        self.write_scene()
        generated = self.proj / "src/generated"
        generated.mkdir()
        grid = {"x0": 0.45, "z0": -0.5, "res": 1, "nx": 2, "nz": 1, "h": [0.8, None]}
        (generated / "floor.json").write_text(json.dumps(grid), encoding="utf-8")
        result = self.run_roadsurface("0,0", "2.6,0", "--pad", "0", "--half", "0.2", "--name", "fallback")
        data = json.loads((generated / "paint_fallback.json").read_bytes())
        for key in ("hMed", "hTop"):
            for u, expected in ((0.1, 0.01), (0.9, 0.81), (2.0, 0.01)):
                self.assertAlmostEqual(sample_scalar(data, key, u, 0), expected, delta=0.005)
        self.assertIn("filled h:0 ", result.stdout)

    def test_unmapped_grade_warns_about_filled_share_until_slab_is_widened(self):
        u, v = grid_points(-0.4, 4.4, -0.6, 0.6)
        xyz = np.column_stack((u, 0.24 * u, v))
        write_ply(self.proj / "public/scene.ply", xyz, np.full_like(xyz, 0.4))
        self.write_scene()
        args = ("0,0", "4,0", "--pad", "0", "--half", "0.3", "--name", "grade")
        result = self.run_roadsurface(*args)
        self.assertRegex(result.stdout, r"WARNING: [\d.]+% of grid cells were filled.*--slab LO,HI")
        widened = self.run_roadsurface(*args, "--slab", "-0.45,1.2")
        self.assertNotIn("WARNING", widened.stdout)
        data = json.loads((self.proj / "src/generated/paint_grade.json").read_bytes())
        self.assertAlmostEqual(sample_scalar(data, "hTop", 4, 0), 0.96, delta=0.005)

    def test_warns_at_either_slab_edge_relative_to_the_mapped_floor(self):
        u, v = grid_points(-0.4, 1.4, -0.8, 0.8)
        xyz = np.column_stack((u, np.full_like(u, 0.91), v))
        write_ply(self.proj / "public/scene.ply", xyz, np.full_like(xyz, 0.4))
        self.write_scene()
        generated = self.proj / "src/generated"
        generated.mkdir()
        grid = {"x0": -1, "z0": -1, "res": 3, "nx": 1, "nz": 1, "h": [0.8]}
        (generated / "floor.json").write_text(json.dumps(grid), encoding="utf-8")
        for bounds in ("0.09,0.45", "-0.45,0.13"):
            with self.subTest(bounds=bounds):
                result = self.run_roadsurface("0,0", "1,0", "--pad", "0", "--half", "0.3",
                                              "--name", "edge", "--slab", bounds)
                self.assertIn("filled h:0 ", result.stdout)
                self.assertRegex(result.stdout, r"WARNING: 100(?:\.0)?% of grid cells.*3 cm.*--slab LO,HI")

    def test_mapped_step_uses_world_cells_and_fills_at_the_local_level(self):
        # u points along world z, with two treads meeting at z=2.05.
        u, v = grid_points(-1, 4, -1.5, 1.5)
        x, z = 3 - v, 1 + u
        raised = z >= 2.05
        keep = np.hypot(u - 1.4, v) > 0.36
        xyz = np.column_stack((x, np.where(raised, 0.813, 0.013), z))
        table = xyz[raised].copy()
        table[:, 1] += 0.75
        xyz = np.vstack((xyz[keep], table))
        write_ply(self.proj / "public/scene.ply", xyz, np.full_like(xyz, 0.4))
        room = {"C": [3, 1], "A": [0, 1], "N": [-1, 0]}
        self.write_scene(extra={"room": room})
        generated = self.proj / "src/generated"
        generated.mkdir()
        # The first row is level zero. Rows 1 and 2 are the raised floor.
        grid = {"x0": 0, "z0": 0.05, "res": 2, "nx": 3, "nz": 3, "h": [0]*3 + [0.8]*6}
        (generated / "floor.json").write_text(json.dumps(grid), encoding="utf-8")
        res = self.run_roadsurface("0,0", "3,0", "--pad", "0", "--half", "0.5", "--name", "step")
        data = json.loads((generated / "paint_step.json").read_bytes())
        expected = np.where(np.arange(data["ns"]) * data["step"] >= 1.05, 0.813, 0.013)
        for key in ("hMed", "hTop"):
            actual = np.array(data[key]).reshape(data["nd"], data["ns"])
            self.assertLessEqual(np.max(abs(actual - expected)), 0.005, key)
        self.assertRegex(res.stdout, r"filled h:[1-9]\d*")

    def test_place_floor_map_and_asymmetric_slab_override(self):
        u, v = grid_points(-1, 2, -1, 1)
        xyz = np.column_stack((u, np.full_like(u, 1.36), v))
        write_ply(self.proj / "public/scene.ply", xyz, np.full_like(xyz, 0.4))
        self.write_scene()
        cfg = json.loads((self.proj / "src/scene.json").read_bytes())
        self.write_scene(extra={"places": [dict(cfg, name="upper")]})
        generated = self.proj / "src/generated"
        generated.mkdir()
        grid = {"x0": -2, "z0": -2, "res": 5, "nx": 1, "nz": 1, "h": [0.80]}
        (generated / "floors.json").write_text(json.dumps([None, grid]), encoding="utf-8")
        args = ("0,0", "1,0", "--pad", "0", "--half", "0.3", "--name", "upper", "--place", "upper")
        default = self.run_roadsurface(*args, check=False)
        self.assertNotEqual(default.returncode, 0)
        self.assertIn("no ground", default.stderr)
        self.run_roadsurface(*args, "--slab", "0.50,0.61")
        data = json.loads((generated / "paint_upper.json").read_bytes())
        for key in ("hMed", "hTop"):
            self.assertLessEqual(np.max(abs(np.array(data[key]) - 1.36)), 0.005, key)

    def test_flat_plane_with_one_dark_disk(self):
        rng = np.random.default_rng(7)
        u, v = grid_points(-2.0, 8.0, -3.0, 3.0, spacing=0.05, rng=rng)
        y_true = 0.12
        y = np.full_like(u, y_true) + rng.normal(0.0, 0.001, u.size)

        disk_u, disk_v, disk_r = 2.6, 0.45, 0.48
        in_disk = (u - disk_u) ** 2 + (v - disk_v) ** 2 <= disk_r ** 2
        rgb = np.tile(np.array([0.42, 0.42, 0.42], dtype=np.float32), (u.size, 1))
        rgb[in_disk] = np.array([0.06, 0.06, 0.06], dtype=np.float32)

        xyz = np.column_stack([u, y, v])
        write_ply(self.proj / "public/scene.ply", xyz, rgb, opacity=0.92)
        self.write_scene()

        self.run_roadsurface("0,0", "6,0", "--name", "crosswalk")
        out_path = self.proj / "src/generated/paint_crosswalk.json"
        self.assertTrue(out_path.is_file(), f"missing {out_path}")
        data = json.loads(out_path.read_text(encoding="utf-8"))

        self.assertEqual(data["name"], "crosswalk")
        self.assertAlmostEqual(data["step"], 0.1, places=6)
        n_cells = data["ns"] * data["nd"]
        self.assertEqual(len(data["hMed"]), n_cells)
        self.assertEqual(len(data["hTop"]), n_cells)
        self.assertEqual(len(data["light"]), 3 * n_cells)
        self.assertEqual(len(data["sun"]), n_cells)

        max_err_med = max(abs(h - y_true) for h in data["hMed"])
        max_err_top = max(abs(h - y_true) for h in data["hTop"])
        self.assertLessEqual(max_err_med, 0.005, f"hMed max error {max_err_med:.4f} m > 5 mm")
        self.assertLessEqual(max_err_top, 0.005, f"hTop max error {max_err_top:.4f} m > 5 mm")

        holes = data["holes"]
        self.assertEqual(len(holes), 1, f"expected 1 hole, got {holes}")
        h = holes[0]
        self.assertEqual(h.get("source"), "detected")
        self.assertEqual(h.get("cue"), "dark")
        self.assertIsInstance(h.get("score"), float)
        self.assertIsInstance(h.get("fit"), float)
        center_err = math.hypot(h["u"] - disk_u, h["v"] - disk_v)
        radius_err = abs(h["r"] - disk_r)
        self.assertLessEqual(center_err, 0.05, f"hole center off by {center_err:.3f} m: {h}")
        self.assertLessEqual(radius_err, 0.05, f"hole radius off by {radius_err:.3f} m: {h}")

    def test_tilted_plane_three_percent_camber_diagonal_line(self):
        rng = np.random.default_rng(19)
        # Diagonal line from (-1.0, -0.5) to (3.8, 3.1): length 6.0 m, along=(0.8, 0.6), across=(-0.6, 0.8)
        u0, v0 = -1.0, -0.5
        u1, v1 = 3.8, 3.1
        au, av = 0.8, 0.6
        cu, cv = -0.6, 0.8

        # Cover the rotated strip with dense ground splats.
        s_pts, d_pts = grid_points(-1.5, 7.5, -2.6, 2.6, spacing=0.05, rng=rng)
        u = u0 + s_pts * au + d_pts * cu
        v = v0 + s_pts * av + d_pts * cv
        # 3% camber across the road plus a mild 1% grade along it.
        y_fn = lambda s, d: 0.05 + 0.01 * s + 0.03 * d
        y = y_fn(s_pts, d_pts) + rng.normal(0.0, 0.001, s_pts.size)
        rgb = np.tile(np.array([0.36, 0.36, 0.36], dtype=np.float32), (u.size, 1))

        write_ply(self.proj / "public/scene.ply", np.column_stack([u, y, v]), rgb, opacity=0.9)
        self.write_scene()

        self.run_roadsurface(f"{u0},{v0}", f"{u1},{v1}", "--name", "camber")
        data = json.loads((self.proj / "src/generated/paint_camber.json").read_text(encoding="utf-8"))

        self.assertEqual(data["holes"], [])
        self.assertAlmostEqual(data["along"][0], au, places=5)
        self.assertAlmostEqual(data["along"][1], av, places=5)
        self.assertAlmostEqual(data["across"][0], cu, places=5)
        self.assertAlmostEqual(data["across"][1], cv, places=5)

        # Verify every grid node and interior interpolated sample stays within 5 mm.
        ou, ov = data["origin"]
        step = data["step"]
        max_err_med = 0.0
        max_err_top = 0.0
        for j in range(data["nd"]):
            for i in range(data["ns"]):
                gu = ou + i * step * au + j * step * cu
                gv = ov + i * step * av + j * step * cv
                gs = (gu - u0) * au + (gv - v0) * av
                gd = (gu - u0) * cu + (gv - v0) * cv
                yt = y_fn(gs, gd)
                idx = j * data["ns"] + i
                max_err_med = max(max_err_med, abs(data["hMed"][idx] - yt))
                max_err_top = max(max_err_top, abs(data["hTop"][idx] - yt))

        self.assertLessEqual(max_err_med, 0.005, f"tilted hMed max error {max_err_med:.4f} m > 5 mm")
        self.assertLessEqual(max_err_top, 0.005, f"tilted hTop max error {max_err_top:.4f} m > 5 mm")

        for s_q in (-0.8, 0.5, 3.0, 5.7, 6.8):
            for d_q in (-1.85, -0.73, 0.0, 0.91, 1.85):
                uq = u0 + s_q * au + d_q * cu
                vq = v0 + s_q * av + d_q * cv
                yt = y_fn(s_q, d_q)
                self.assertAlmostEqual(sample_scalar(data, "hMed", uq, vq), yt, delta=0.005)
                self.assertAlmostEqual(sample_scalar(data, "hTop", uq, vq), yt, delta=0.005)

    def test_no_ground_under_line_fails_with_plain_message(self):
        rng = np.random.default_rng(31)
        u, v = grid_points(-2.0, 6.0, -2.0, 2.0, spacing=0.1, rng=rng)
        # Only ceiling splats at y = 3.5 m: nothing in the ground slab.
        xyz = np.column_stack([u, np.full_like(u, 3.5), v])
        rgb = np.tile(np.array([0.5, 0.5, 0.5], dtype=np.float32), (u.size, 1))
        write_ply(self.proj / "public/scene.ply", xyz, rgb, opacity=0.9)
        self.write_scene()

        res = self.run_roadsurface("0,0", "4,0", "--name", "empty", check=False)
        self.assertNotEqual(res.returncode, 0)
        self.assertNotIn("Traceback", res.stderr)
        self.assertIn("no ground", res.stderr.lower())
        self.assertFalse((self.proj / "src/generated/paint_empty.json").exists())

        # Also test splats at ground height, but far outside the requested line.
        cache = self.proj / "tools/out/splats.npy"
        if cache.exists():
            cache.unlink()
        xyz_far = np.column_stack([u + 50.0, np.zeros_like(u), v + 50.0])
        write_ply(self.proj / "public/scene.ply", xyz_far, rgb, opacity=0.9)

        res_far = self.run_roadsurface("0,0", "4,0", "--name", "far", check=False)
        self.assertNotEqual(res_far.returncode, 0)
        self.assertNotIn("Traceback", res_far.stderr)
        self.assertIn("no ground", res_far.stderr.lower())
        self.assertFalse((self.proj / "src/generated/paint_far.json").exists())

    def test_sun_and_shade_illumination_without_false_hole(self):
        rng = np.random.default_rng(43)
        u, v = grid_points(-2.0, 8.0, -3.0, 3.0, spacing=0.05, rng=rng)
        y = np.zeros_like(u)
        rgb = np.tile(np.array([0.20, 0.20, 0.22], dtype=np.float32), (u.size, 1))
        # Wide sunlit half (u > 3.0): must raise light & sun, and shade must not register as a hole.
        rgb[u > 3.0] = np.array([0.48, 0.46, 0.42], dtype=np.float32)

        write_ply(self.proj / "public/scene.ply", np.column_stack([u, y, v]), rgb, opacity=0.9)
        self.write_scene()

        self.run_roadsurface("0,0", "6,0", "--name", "sunshade")
        data = json.loads((self.proj / "src/generated/paint_sunshade.json").read_text(encoding="utf-8"))

        self.assertEqual(data["holes"], [])
        light_shade = sample_rgb(data, "light", 1.0, 0.0)
        light_sun = sample_rgb(data, "light", 5.0, 0.0)
        sun_shade = sample_scalar(data, "sun", 1.0, 0.0)
        sun_lit = sample_scalar(data, "sun", 5.0, 0.0)
        self.assertGreater(sum(light_sun), sum(light_shade) + 0.3)
        self.assertGreater(sun_lit, 0.5)
        self.assertLess(sun_shade, 0.1)

    def test_sparse_missing_gap_is_not_reported_as_hole(self):
        rng = np.random.default_rng(59)
        u, v = grid_points(-2.0, 8.0, -3.0, 3.0, spacing=0.05, rng=rng)
        # Cut a 0.5 m radius empty hole (no splats at all) — not a dense dark manhole.
        keep = (u - 3.0) ** 2 + (v - 0.0) ** 2 > 0.50 ** 2
        u, v = u[keep], v[keep]
        y = np.zeros_like(u)
        rgb = np.tile(np.array([0.40, 0.40, 0.40], dtype=np.float32), (u.size, 1))

        write_ply(self.proj / "public/scene.ply", np.column_stack([u, y, v]), rgb, opacity=0.9)
        self.write_scene()

        self.run_roadsurface("0,0", "6,0", "--name", "gap")
        data = json.loads((self.proj / "src/generated/paint_gap.json").read_text(encoding="utf-8"))

        self.assertEqual(data["holes"], [])
        self.assertAlmostEqual(sample_scalar(data, "hMed", 3.0, 0.0), 0.0, delta=0.005)

    def test_captured_marks_a_filled_gap_in_height_grid_order(self):
        u, v = grid_points(-0.4, 2.4, -0.7, 0.7, spacing=0.04)
        keep = np.abs(u - 1.0) > 0.35
        xyz = np.column_stack((u[keep], np.zeros(keep.sum()), v[keep]))
        write_ply(self.proj / "public/scene.ply", xyz, np.full_like(xyz, 0.4))
        self.write_scene()
        self.run_roadsurface("0,0", "2,0", "--name", "capture", "--pad", "0", "--half", "0.4", "--no-detect")
        data = json.loads((self.proj / "src/generated/paint_capture.json").read_bytes())
        self.assertEqual(len(data["captured"]), len(data["hMed"]))
        self.assertEqual(set(data["captured"]), {0, 1})
        self.assertAlmostEqual(sample_scalar(data, "hMed", 1.0, 0.0), 0.0)
        self.assertAlmostEqual(sample_scalar(data, "captured", 1.0, 0.0), 0.0)
        self.assertAlmostEqual(sample_scalar(data, "captured", 2.0, 0.0), 1.0)

    def test_place_flag_rotated_room_debug_and_determinism(self):
        rng = np.random.default_rng(71)
        u, v = grid_points(-2.0, 6.0, -3.0, 3.0, spacing=0.06, rng=rng)
        rgb = np.tile(np.array([0.4, 0.4, 0.4], dtype=np.float32), (u.size, 1))
        write_ply(self.proj / "public/first.ply", np.column_stack([u, np.zeros_like(u), v]), rgb)

        # Second place uses a shifted/rotated room frame and floor = 0.20 m (world y = 0.55 -> h = 0.35 m).
        c_x, c_z = 1.5, -2.0
        a_x, a_z = 0.6, 0.8
        n_x, n_z = -0.8, 0.6
        wx = c_x + u * a_x + v * n_x
        wz = c_z + u * a_z + v * n_z
        write_ply(self.proj / "public/second.ply", np.column_stack([wx, np.full_like(u, 0.55), wz]), rgb)
        self.write_scene(
            ply_rel="public/first.ply",
            extra={
                "name": "entry",
                "places": [
                    {
                        "name": "plaza",
                        "ply": "public/second.ply",
                        "scale": 1.0,
                        "flipX": False,
                        "rot": [0.0, 0.0, 0.0],
                        "floor": 0.20,
                        "room": {"C": [c_x, c_z], "A": [a_x, a_z], "N": [n_x, n_z]},
                    }
                ],
            },
        )

        debug_dir = self.proj / "tools/out/debug_maps"
        self.run_roadsurface("0,0", "4,0", "--name", "p2", "--place", "plaza", "--debug", str(debug_dir))
        out_path = self.proj / "src/generated/paint_p2.json"
        first_bytes = out_path.read_bytes()
        data = json.loads(first_bytes.decode("utf-8"))
        self.assertEqual(data["place"], "plaza")
        self.assertAlmostEqual(sample_scalar(data, "hMed", 2.0, 0.0), 0.35, delta=0.005)
        for png in ("road_height_map.png", "road_luma_map.png", "road_light_map.png", "road_sun_map.png", "road_holes_map.png"):
            self.assertTrue((debug_dir / png).is_file(), f"missing debug map {png}")
        self.assertTrue((debug_dir / "road_holes_log.txt").is_file(), "missing debug candidate log")

        self.run_roadsurface("0,0", "4,0", "--name", "p2", "--place", "plaza")
        self.assertEqual(first_bytes, out_path.read_bytes())

    def test_realistic_cover_with_blurred_edge_texture_noise_and_nearby_stripe(self):
        rng = np.random.default_rng(123)
        u, v = grid_points(-1.5, 7.5, -2.5, 2.5, spacing=0.05, rng=rng, jitter=0.015)
        y = rng.normal(0.0, 0.003, u.size)
        op = rng.uniform(0.7, 0.95, u.size)

        # Asphalt (~0.40 luma with noise) + realistic cover at (3.00, 0.35), r=0.50:
        # ~0.75 contrast ratio, 6 cm blurred edge, embossed waffle texture, and a bright white stripe nearby.
        disk_u, disk_v, disk_r = 3.00, 0.35, 0.50
        luma = 0.40 + rng.normal(0.0, 0.025, u.size)
        dist = np.hypot(u - disk_u, v - disk_v)
        blend = 1.0 / (1.0 + np.exp((dist - disk_r) / 0.025))
        emboss = 0.035 * np.sin(u * 38.0) * np.cos(v * 38.0)
        luma = luma * (1.0 - 0.25 * blend) + emboss * blend

        stripe = (u >= 1.4) & (u <= 2.1) & (v >= -1.5) & (v <= 1.5)
        luma[stripe] = 0.88 + rng.normal(0.0, 0.02, int(stripe.sum()))
        luma = np.clip(luma, 0.02, 0.98)
        rgb = np.repeat(luma[:, None], 3, axis=1).astype(np.float32)

        write_ply(self.proj / "public/scene.ply", np.column_stack([u, y, v]), rgb, opacity=op)
        self.write_scene()

        debug_dir = self.proj / "tools/out/debug_real"
        res = self.run_roadsurface("0,0", "6,0", "--name", "realcover", "--debug", str(debug_dir))
        data = json.loads((self.proj / "src/generated/paint_realcover.json").read_text(encoding="utf-8"))

        holes = data["holes"]
        self.assertEqual(len(holes), 1, f"expected 1 cover, got {holes}")
        h = holes[0]
        self.assertEqual(h.get("source"), "detected")
        self.assertEqual(h.get("cue"), "dark")
        self.assertIsInstance(h.get("score"), float)
        self.assertIsInstance(h.get("fit"), float)
        self.assertIn("WARNING", res.stdout)
        center_err = math.hypot(h["u"] - disk_u, h["v"] - disk_v)
        radius_err = abs(h["r"] - disk_r)
        self.assertLessEqual(center_err, 0.05, f"center off by {center_err:.3f} m: {h}")
        self.assertLessEqual(radius_err, 0.05, f"radius off by {radius_err:.3f} m: {h}")
        self.assertTrue((debug_dir / "road_luma_map.png").is_file())
        log_txt = (debug_dir / "road_holes_log.txt").read_text(encoding="utf-8")
        self.assertIn("ACCEPT", log_txt)

    def test_plain_asphalt_beside_white_stripe_gives_no_hole(self):
        rng = np.random.default_rng(141)
        u, v = grid_points(-1.5, 7.5, -2.5, 2.5, spacing=0.05, rng=rng, jitter=0.015)
        y = rng.normal(0.0, 0.002, u.size)
        luma = 0.38 + rng.normal(0.0, 0.025, u.size)
        # Zebra-style bright white stripes across the road, plain asphalt beside and between them.
        for v_bar in (-1.0, 0.0, 1.0):
            stripe = (u >= 1.2) & (u <= 2.4) & (np.abs(v - v_bar) <= 0.25)
            luma[stripe] = 0.90 + rng.normal(0.0, 0.02, int(stripe.sum()))
        luma = np.clip(luma, 0.02, 0.98)
        rgb = np.repeat(luma[:, None], 3, axis=1).astype(np.float32)

        write_ply(self.proj / "public/scene.ply", np.column_stack([u, y, v]), rgb, opacity=0.9)
        self.write_scene()

        self.run_roadsurface("0,0", "6,0", "--name", "plainstripe")
        data = json.loads((self.proj / "src/generated/paint_plainstripe.json").read_text(encoding="utf-8"))
        self.assertEqual(data["holes"], [], f"false holes beside white stripes: {data['holes']}")

    def test_given_holes_and_no_detect_flag(self):
        rng = np.random.default_rng(167)
        u, v = grid_points(-1.5, 7.5, -2.5, 2.5, spacing=0.06, rng=rng)
        y = np.zeros_like(u)
        rgb = np.tile(np.array([0.42, 0.42, 0.42], dtype=np.float32), (u.size, 1))
        # One real dark disk at (2.5, 0.0, r=0.45).
        rgb[np.hypot(u - 2.5, v - 0.0) <= 0.45] = np.array([0.08, 0.08, 0.08], dtype=np.float32)
        write_ply(self.proj / "public/scene.ply", np.column_stack([u, y, v]), rgb, opacity=0.9)
        self.write_scene()

        # 1) --no-detect alone returns no holes even with the dark disk present.
        self.run_roadsurface("0,0", "6,0", "--name", "nodet", "--no-detect")
        d0 = json.loads((self.proj / "src/generated/paint_nodet.json").read_text(encoding="utf-8"))
        self.assertEqual(d0["holes"], [])

        # 2) --no-detect + repeatable --hole returns only the given holes marked source="given".
        self.run_roadsurface(
            "0,0", "6,0", "--name", "givenonly", "--no-detect",
            "--hole", "4.2,-0.3,0.48", "--hole", "1.1,0.5,0.35",
        )
        d1 = json.loads((self.proj / "src/generated/paint_givenonly.json").read_text(encoding="utf-8"))
        self.assertEqual(
            d1["holes"],
            [
                {"u": 1.1, "v": 0.5, "r": 0.35, "source": "given"},
                {"u": 4.2, "v": -0.3, "r": 0.48, "source": "given"},
            ],
        )

        # 3) Detection enabled + one given hole elsewhere -> both given and detected holes written;
        # detected carries cue/score/fit, given carries none of them.
        self.run_roadsurface("0,0", "6,0", "--name", "mixed", "--hole", "4.8,0.6,0.40")
        d2 = json.loads((self.proj / "src/generated/paint_mixed.json").read_text(encoding="utf-8"))
        self.assertEqual(len(d2["holes"]), 2, d2["holes"])
        self.assertEqual(d2["holes"][0]["source"], "detected")
        self.assertEqual(d2["holes"][0]["cue"], "dark")
        self.assertIsInstance(d2["holes"][0]["score"], float)
        self.assertIsInstance(d2["holes"][0]["fit"], float)
        self.assertAlmostEqual(d2["holes"][0]["u"], 2.5, delta=0.05)
        self.assertEqual(d2["holes"][1], {"u": 4.8, "v": 0.6, "r": 0.4, "source": "given"})
        for key in ("cue", "score", "fit"):
            self.assertNotIn(key, d2["holes"][1])

    def test_mottled_tiled_floor_gives_no_hole(self):
        rng = np.random.default_rng(211)
        u, v = grid_points(-1.5, 6.5, -2.5, 2.5, spacing=0.05, rng=rng, jitter=0.015)
        y = rng.normal(0.0, 0.002, u.size)

        # Flat tiled station floor (0.40 m tiles): mottled tile albedos + darker grout seams + finer splats on grout
        # and occasional mottled tile patches (exercises both rim and dark cues with no real cover).
        tile_u = np.floor(u / 0.40).astype(int)
        tile_v = np.floor(v / 0.40).astype(int)
        tile_hash = np.sin(tile_u * 12.9898 + tile_v * 78.233) * 43758.5453
        tile_tone = (tile_hash - np.floor(tile_hash)) * 0.14 - 0.07  # +/-0.07 per tile
        mottle = 0.04 * np.sin(u * 2.1) * np.cos(v * 2.3) + 0.03 * np.cos(u * 3.7 + v * 1.9)
        on_grout = (np.abs((u / 0.40) - np.round(u / 0.40)) < 0.06) | (np.abs((v / 0.40) - np.round(v / 0.40)) < 0.06)

        luma = 0.46 + tile_tone + mottle + rng.normal(0.0, 0.025, u.size)
        luma[on_grout] -= 0.10
        luma = np.clip(luma, 0.05, 0.92)
        rgb = np.repeat(luma[:, None], 3, axis=1).astype(np.float32)

        # Varied splat scales: smaller splats along tile grout lines and mottled patches (typical 3DGS floor scan).
        s_log = np.full(u.size, math.log(0.065), dtype=np.float32)
        s_log[on_grout] = math.log(0.028)
        patch = (np.sin(u * 1.8) * np.sin(v * 2.2)) > 0.55
        s_log[patch] = math.log(0.036)
        scales = np.column_stack([s_log, np.full(u.size, -4.5, dtype=np.float32), s_log])

        write_ply(self.proj / "public/scene.ply", np.column_stack([u, y, v]), rgb, opacity=0.9, scales=scales)
        self.write_scene()

        self.run_roadsurface("0,0", "5,0", "--name", "tiles")
        data = json.loads((self.proj / "src/generated/paint_tiles.json").read_text(encoding="utf-8"))
        self.assertEqual(data["holes"], [], f"false hole on mottled tiled floor: {data['holes']}")


if __name__ == "__main__":
    unittest.main()
