import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np


ROOT = Path(__file__).resolve().parents[2]
SCENE_PY = ROOT / "core/tools/scene.py"
PLACESHEET_PY = ROOT / "core/tools/placesheet.py"
SH_C0 = 0.2820948

PROPS = (
    "x", "y", "z",
    "f_dc_0", "f_dc_1", "f_dc_2",
    "opacity",
    "scale_0", "scale_1", "scale_2",
    "rot_0", "rot_1", "rot_2", "rot_3",
)


def write_ply(path, rgb, opacity, scales=None, rots=None, xyz=None):
    rgb = np.asarray(rgb, dtype=np.float32)
    n = len(rgb)
    op = np.broadcast_to(np.asarray(opacity, dtype=np.float32), (n,))
    if xyz is None:
        xyz = np.zeros((n, 3), dtype=np.float32)
    else:
        xyz = np.asarray(xyz, dtype=np.float32)
    if scales is None:
        scales = np.tile(np.array([-1.0, -4.0, -1.0], dtype=np.float32), (n, 1))
    else:
        scales = np.asarray(scales, dtype=np.float32)
    if rots is None:
        rots = np.tile(np.array([1.0, 0.0, 0.0, 0.0], dtype=np.float32), (n, 1))
    else:
        rots = np.asarray(rots, dtype=np.float32)

    data = np.zeros((n, len(PROPS)), dtype=np.float32)
    data[:, 0:3] = xyz
    data[:, 3:6] = (rgb - 0.5) / SH_C0
    op_clipped = np.clip(op, 1e-5, 1.0 - 1e-5)
    data[:, 6] = np.log(op_clipped / (1.0 - op_clipped))
    data[:, 7:10] = scales
    data[:, 10:14] = rots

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


def hex_to_rgb255(color):
    assert re.fullmatch(r"#[0-9a-f]{6}", color), f"not #rrggbb: {color!r}"
    return tuple(int(color[i:i + 2], 16) for i in (1, 3, 5))


def max_channel_diff(hex_a, hex_b):
    a = hex_to_rgb255(hex_a)
    b = hex_to_rgb255(hex_b)
    return max(abs(x - y) for x, y in zip(a, b))


def quats_from_y(normals):
    """Unit quaternions (w, x, y, z) that rotate local +Y onto each unit normal."""
    n = np.asarray(normals, dtype=np.float64)
    n = n / np.linalg.norm(n, axis=1, keepdims=True)
    q = np.zeros((len(n), 4), dtype=np.float64)
    opposite = n[:, 1] <= -0.9999
    q[opposite, 1] = 1.0
    m = ~opposite
    q[m, 0] = 1.0 + n[m, 1]
    q[m, 1] = n[m, 2]
    q[m, 3] = -n[m, 0]
    q[m] /= np.linalg.norm(q[m], axis=1, keepdims=True)
    return q.astype(np.float32)


def tilted_normals(base, count, max_deg, rng):
    """Unit normals randomly tilted up to max_deg from base."""
    b = np.asarray(base, dtype=np.float64)
    b = b / np.linalg.norm(b)
    ref = np.array([1.0, 0.0, 0.0]) if abs(b[0]) < 0.9 else np.array([0.0, 1.0, 0.0])
    e1 = np.cross(b, ref)
    e1 /= np.linalg.norm(e1)
    e2 = np.cross(b, e1)
    ang = rng.uniform(0.0, math.radians(max_deg), count)
    phi = rng.uniform(0.0, 2.0 * math.pi, count)
    n = (
        np.cos(ang)[:, None] * b
        + np.sin(ang)[:, None] * (np.cos(phi)[:, None] * e1 + np.sin(phi)[:, None] * e2)
    )
    return n / np.linalg.norm(n, axis=1, keepdims=True)


def oriented_splats(count, rgb, normal, opacity=0.9, rng=None, random_flip=False, flip_x_capture=False):
    """Build splats on a room surface whose shortest scale axis rotates to the given cardinal normal."""
    r = rng if rng is not None else np.random.default_rng(0)
    n = tuple(normal)
    if n == (0, 1, 0):
        scale = [-1.0, -4.0, -1.0]
        rot_pos, rot_neg = [1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0]
        xyz = np.column_stack([r.uniform(-2.0, 2.0, count), np.zeros(count), r.uniform(-2.0, 2.0, count)])
    elif n == (1, 0, 0):
        scale = [-4.0, -1.0, -1.0]
        rot_pos, rot_neg = [1.0, 0.0, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0]
        xyz = np.column_stack([np.full(count, -3.0), r.uniform(0.5, 2.5, count), r.uniform(-2.0, 2.0, count)])
    elif n == (-1, 0, 0):
        scale = [-4.0, -1.0, -1.0]
        rot_pos, rot_neg = [0.0, 0.0, 1.0, 0.0], [1.0, 0.0, 0.0, 0.0]
        xyz = np.column_stack([np.full(count, 3.0), r.uniform(0.5, 2.5, count), r.uniform(-2.0, 2.0, count)])
    elif n == (0, 0, 1):
        scale = [-1.0, -1.0, -4.0]
        rot_pos, rot_neg = [1.0, 0.0, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0]
        xyz = np.column_stack([r.uniform(-2.0, 2.0, count), r.uniform(0.5, 2.5, count), np.full(count, -3.0)])
    elif n == (0, 0, -1):
        scale = [-1.0, -1.0, -4.0]
        rot_pos, rot_neg = [0.0, 0.0, 1.0, 0.0], [1.0, 0.0, 0.0, 0.0]
        xyz = np.column_stack([r.uniform(-2.0, 2.0, count), r.uniform(0.5, 2.5, count), np.full(count, 3.0)])
    else:
        raise ValueError(f"unsupported cardinal normal: {normal}")

    if flip_x_capture:
        # Simulate an upside-down capture (180 deg about X) before scene.json flipX restores it.
        xyz[:, 1] *= -1.0
        xyz[:, 2] *= -1.0

    rots = np.tile(np.array(rot_pos, dtype=np.float32), (count, 1))
    if random_flip:
        flipped = r.random(count) < 0.5
        rots[flipped] = np.array(rot_neg, dtype=np.float32)

    return (
        np.tile(np.array(rgb, dtype=np.float32), (count, 1)),
        np.full(count, opacity, dtype=np.float32),
        np.tile(np.array(scale, dtype=np.float32), (count, 1)),
        rots,
        xyz.astype(np.float32),
    )


class PlaceSheetTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.proj = Path(temp.name)
        self.env = dict(os.environ, SPLAT_CACHE=str(self.proj / "cache"))
        (self.proj / "tools").mkdir()
        (self.proj / "src").mkdir()
        shutil.copy2(SCENE_PY, self.proj / "tools/scene.py")
        self.assertTrue(PLACESHEET_PY.exists(), f"missing {PLACESHEET_PY}")
        shutil.copy2(PLACESHEET_PY, self.proj / "tools/placesheet.py")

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

    def run_placesheet(self, *args):
        result = subprocess.run(
            [sys.executable, "-I", "tools/placesheet.py", *args],
            cwd=self.proj, env=self.env,
            capture_output=True,
            text=True,
            timeout=8,
        )
        self.assertEqual(result.returncode, 0, f"stderr:\n{result.stderr}\nstdout:\n{result.stdout}")
        self.stdout = result.stdout
        return json.loads((self.proj / "src/place.json").read_text(encoding="utf-8"))

    def test_palette_red_and_blue_opaque_splats(self):
        rgb = np.vstack([
            np.tile([1.0, 0.0, 0.0], (2000, 1)),
            np.tile([0.0, 0.0, 1.0], (1000, 1)),
        ])
        write_ply(self.proj / "public/scene.ply", rgb, opacity=0.95)
        self.write_scene()

        place = self.run_placesheet()
        palette = place["measured"]["palette"]
        self.assertEqual(len(palette), 6)
        self.assertLessEqual(max_channel_diff(palette[0], "#ff0000"), 8, palette)
        self.assertLessEqual(max_channel_diff(palette[1], "#0000ff"), 8, palette)

    def test_palette_with_noise_and_transparent_splats(self):
        rng = np.random.default_rng(42)
        red = np.clip([1.0, 0.0, 0.0] + rng.normal(0.0, 0.015, (2000, 3)), 0.0, 1.0)
        blue = np.clip([0.0, 0.0, 1.0] + rng.normal(0.0, 0.015, (1000, 3)), 0.0, 1.0)
        green_trans = np.tile([0.0, 1.0, 0.0], (4000, 1))
        rgb = np.vstack([red, blue, green_trans])
        op = np.concatenate([np.full(3000, 0.9), np.full(4000, 0.02)])
        write_ply(self.proj / "public/scene.ply", rgb, opacity=op)
        self.write_scene()

        place = self.run_placesheet()
        palette = place["measured"]["palette"]
        self.assertEqual(len(palette), 6)
        self.assertLessEqual(max_channel_diff(palette[0], "#ff0000"), 8, palette)
        self.assertLessEqual(max_channel_diff(palette[1], "#0000ff"), 8, palette)

    def test_brightness_mid_gray_and_neutral_kelvin(self):
        rgb = np.tile([0.5, 0.5, 0.5], (1000, 1))
        write_ply(self.proj / "public/scene.ply", rgb, opacity=0.9)
        self.write_scene()

        place = self.run_placesheet()
        measured = place["measured"]
        self.assertAlmostEqual(measured["brightness"], 0.5, delta=0.02)
        self.assertEqual(measured["kelvin"] % 100, 0)
        self.assertAlmostEqual(measured["kelvin"], 6500, delta=200)

    def test_preserves_existing_fields_and_creates_when_missing(self):
        rgb = np.tile([0.5, 0.5, 0.5], (200, 1))
        write_ply(self.proj / "public/scene.ply", rgb, opacity=0.9)
        self.write_scene()

        created = self.run_placesheet()
        self.assertEqual(created["name"], "")
        self.assertIsInstance(created["measured"], dict)

        existing = {
            "name": "Grand Arcade",
            "location": "Milan",
            "era": "1930s",
            "setting": "covered street arcade",
            "materials": ["terrazzo", "iron"],
            "mood": "warm morning sun under glass",
            "measured": None,
        }
        (self.proj / "src/place.json").write_text(json.dumps(existing, indent=2) + "\n", encoding="utf-8")

        updated = self.run_placesheet()
        for key in ("name", "location", "era", "setting", "materials", "mood"):
            self.assertEqual(updated[key], existing[key])
        self.assertIsInstance(updated["measured"], dict)
        self.assertAlmostEqual(updated["measured"]["brightness"], 0.5, delta=0.02)

    def test_kelvin_warm_and_cool(self):
        write_ply(self.proj / "public/scene.ply", np.tile([0.85, 0.65, 0.45], (500, 1)), opacity=0.9)
        self.write_scene()
        warm = self.run_placesheet()["measured"]["kelvin"]

        # The second PLY must invalidate the cache without manual cleanup.
        write_ply(self.proj / "public/scene.ply", np.tile([0.50, 0.60, 0.78], (500, 1)), opacity=0.9)
        cool = self.run_placesheet()["measured"]["kelvin"]

        self.assertEqual(warm % 100, 0)
        self.assertEqual(cool % 100, 0)
        self.assertLess(warm, 4500)
        self.assertGreater(cool, 7500)

    def write_room_ply(self, groups, ply_rel="public/scene.ply"):
        write_ply(
            self.proj / ply_rel,
            np.vstack([g[0] for g in groups]),
            np.concatenate([g[1] for g in groups]),
            scales=np.vstack([g[2] for g in groups]),
            rots=np.vstack([g[3] for g in groups]),
            xyz=np.vstack([g[4] for g in groups]),
        )

    def test_key_light_null_when_uniform(self):
        groups = [
            oriented_splats(400, [0.5, 0.5, 0.5], (0, 1, 0)),
            oriented_splats(100, [0.5, 0.5, 0.5], (1, 0, 0)),
            oriented_splats(100, [0.5, 0.5, 0.5], (-1, 0, 0)),
            oriented_splats(100, [0.5, 0.5, 0.5], (0, 0, 1)),
            oriented_splats(100, [0.5, 0.5, 0.5], (0, 0, -1)),
        ]
        self.write_room_ply(groups)
        self.write_scene()

        measured = self.run_placesheet()["measured"]
        self.assertIsNone(measured["keyLight"])

    def test_key_light_overhead(self):
        rng = np.random.default_rng(11)
        groups = [
            oriented_splats(400, [0.85, 0.85, 0.85], (0, 1, 0), rng=rng, random_flip=True, flip_x_capture=True),
            oriented_splats(150, [0.35, 0.35, 0.35], (1, 0, 0), rng=rng, random_flip=True, flip_x_capture=True),
            oriented_splats(150, [0.35, 0.35, 0.35], (-1, 0, 0), rng=rng, random_flip=True, flip_x_capture=True),
            oriented_splats(150, [0.35, 0.35, 0.35], (0, 0, 1), rng=rng, random_flip=True, flip_x_capture=True),
            oriented_splats(150, [0.35, 0.35, 0.35], (0, 0, -1), rng=rng, random_flip=True, flip_x_capture=True),
        ]
        self.write_room_ply(groups)
        self.write_scene(extra={"flipX": True})

        key = self.run_placesheet()["measured"]["keyLight"]
        self.assertEqual(key, [0.0, 1.0, 0.0])

    def test_key_light_overhead_and_angled(self):
        groups = [
            oriented_splats(400, [0.80, 0.80, 0.80], (0, 1, 0)),
            oriented_splats(200, [0.70, 0.70, 0.70], (1, 0, 0)),
            oriented_splats(200, [0.10, 0.10, 0.10], (-1, 0, 0)),
            oriented_splats(200, [0.40, 0.40, 0.40], (0, 0, 1)),
            oriented_splats(200, [0.40, 0.40, 0.40], (0, 0, -1)),
        ]
        self.write_room_ply(groups)
        self.write_scene()

        key = self.run_placesheet()["measured"]["keyLight"]
        self.assertIsInstance(key, list)
        self.assertEqual(len(key), 3)
        self.assertAlmostEqual(math.sqrt(sum(c * c for c in key)), 1.0, delta=0.02)
        for c in key:
            self.assertAlmostEqual(c, round(c, 2), places=6)
        self.assertAlmostEqual(key[0], 0.6, delta=0.05)
        self.assertAlmostEqual(key[1], 0.8, delta=0.05)
        self.assertAlmostEqual(key[2], 0.0, delta=0.05)

    def test_key_light_angled_randomly_flipped_normals(self):
        rng = np.random.default_rng(123)
        groups = [
            oriented_splats(400, [0.80, 0.80, 0.80], (0, 1, 0), rng=rng, random_flip=True),
            oriented_splats(200, [0.70, 0.70, 0.70], (1, 0, 0), rng=rng, random_flip=True),
            oriented_splats(200, [0.10, 0.10, 0.10], (-1, 0, 0), rng=rng, random_flip=True),
            oriented_splats(200, [0.40, 0.40, 0.40], (0, 0, 1), rng=rng, random_flip=True),
            oriented_splats(200, [0.40, 0.40, 0.40], (0, 0, -1), rng=rng, random_flip=True),
        ]
        self.write_room_ply(groups)
        self.write_scene()

        key = self.run_placesheet()["measured"]["keyLight"]
        self.assertIsInstance(key, list)
        self.assertEqual(len(key), 3)
        self.assertAlmostEqual(math.sqrt(sum(c * c for c in key)), 1.0, delta=0.02)
        self.assertAlmostEqual(key[0], 0.6, delta=0.05)
        self.assertAlmostEqual(key[1], 0.8, delta=0.05)
        self.assertAlmostEqual(key[2], 0.0, delta=0.05)

    def test_key_light_null_when_sides_brighter_without_horizontal_gradient(self):
        rng = np.random.default_rng(29)
        groups = [
            oriented_splats(400, [0.25, 0.25, 0.25], (0, 1, 0), rng=rng, random_flip=True),
            oriented_splats(200, [0.70, 0.70, 0.70], (1, 0, 0), rng=rng, random_flip=True),
            oriented_splats(200, [0.70, 0.70, 0.70], (-1, 0, 0), rng=rng, random_flip=True),
            oriented_splats(200, [0.70, 0.70, 0.70], (0, 0, 1), rng=rng, random_flip=True),
            oriented_splats(200, [0.70, 0.70, 0.70], (0, 0, -1), rng=rng, random_flip=True),
        ]
        self.write_room_ply(groups)
        self.write_scene()

        measured = self.run_placesheet()["measured"]
        self.assertIsNone(measured["keyLight"])

    def test_key_light_horizontal_when_sides_brighter_with_clear_gradient(self):
        rng = np.random.default_rng(31)
        groups = [
            oriented_splats(400, [0.25, 0.25, 0.25], (0, 1, 0), rng=rng, random_flip=True),
            oriented_splats(200, [0.90, 0.90, 0.90], (1, 0, 0), rng=rng, random_flip=True),
            oriented_splats(200, [0.30, 0.30, 0.30], (-1, 0, 0), rng=rng, random_flip=True),
            oriented_splats(200, [0.60, 0.60, 0.60], (0, 0, 1), rng=rng, random_flip=True),
            oriented_splats(200, [0.60, 0.60, 0.60], (0, 0, -1), rng=rng, random_flip=True),
        ]
        self.write_room_ply(groups)
        self.write_scene()

        key = self.run_placesheet()["measured"]["keyLight"]
        self.assertEqual(key, [1.0, 0.0, 0.0])

    def test_key_light_long_street_tilted_and_flipped_normals(self):
        rng = np.random.default_rng(2026)
        n_floor, n_wall = 1200, 500
        # 60 m x 8 m street along Z: floor at y=0, side walls at x=-4 (+X) and x=+4 (-X).
        p_floor = np.column_stack([rng.uniform(-4.0, 4.0, n_floor), np.zeros(n_floor), rng.uniform(-30.0, 30.0, n_floor)])
        p_west = np.column_stack([np.full(n_wall, -4.0), rng.uniform(0.2, 3.0, n_wall), rng.uniform(-30.0, 30.0, n_wall)])
        p_east = np.column_stack([np.full(n_wall, 4.0), rng.uniform(0.2, 3.0, n_wall), rng.uniform(-30.0, 30.0, n_wall)])

        n_floor_true = tilted_normals((0.0, 1.0, 0.0), n_floor, 10.0, rng)
        n_west_true = tilted_normals((1.0, 0.0, 0.0), n_wall, 10.0, rng)
        n_east_true = tilted_normals((-1.0, 0.0, 0.0), n_wall, 10.0, rng)

        xyz = np.vstack([p_floor, p_west, p_east]).astype(np.float32)
        n_true = np.vstack([n_floor_true, n_west_true, n_east_true])
        light = np.array([0.6, 0.8, 0.0])
        lum = np.clip(0.4 + 0.5 * (n_true @ light), 0.0, 1.0)
        rgb = np.repeat(lum[:, None], 3, axis=1).astype(np.float32)

        signs = rng.choice([-1.0, 1.0], size=len(n_true))
        n_flipped = n_true * signs[:, None]
        rots = quats_from_y(n_flipped)
        scales = np.tile(np.array([-1.0, -4.0, -1.0], dtype=np.float32), (len(n_true), 1))

        write_ply(self.proj / "public/scene.ply", rgb, opacity=0.9, scales=scales, rots=rots, xyz=xyz)
        self.write_scene()

        # Verify zero floor or side-wall splats are flipped the wrong way along the 60 m street.
        check = subprocess.run(
            [
                sys.executable, "-I", "-c",
                "import json, sys, numpy as np; sys.path.insert(0, 'tools'); import placesheet, scene; "
                "off, props, n = scene.read_ply_header('public/scene.ply'); "
                "d = np.memmap('public/scene.ply', dtype=np.float32, mode='r', offset=off, shape=(n, len(props))); "
                "p = {k: i for i, k in enumerate(props)}; rows = np.arange(n); "
                "pw = np.stack([d[:, p[k]] for k in 'xyz'], 1).astype(np.float64); "
                "nw = placesheet.orient_normals(pw, placesheet._shortest_axis_normals(d, p, rows, scene.rotation())); "
                "print(json.dumps([int((nw[:1200, 1] > 0.7).sum()), int((nw[1200:1700, 0] > 0.7).sum()), int((nw[1700:, 0] < -0.7).sum())]))",
            ],
            cwd=self.proj, env=self.env,
            capture_output=True,
            text=True,
            timeout=8,
        )
        self.assertEqual(check.returncode, 0, check.stderr)
        self.assertEqual(json.loads(check.stdout), [n_floor, n_wall, n_wall])

        key = self.run_placesheet()["measured"]["keyLight"]
        self.assertIsInstance(key, list)
        self.assertEqual(len(key), 3)
        self.assertAlmostEqual(math.sqrt(sum(c * c for c in key)), 1.0, delta=0.02)
        self.assertAlmostEqual(key[0], 0.6, delta=0.05)
        self.assertAlmostEqual(key[1], 0.8, delta=0.05)
        self.assertAlmostEqual(key[2], 0.0, delta=0.05)

    def test_key_light_room_with_bright_lit_ceiling(self):
        rng = np.random.default_rng(88)
        groups = [
            oriented_splats(400, [0.70, 0.70, 0.70], (0, 1, 0), rng=rng, random_flip=True),
            oriented_splats(200, [0.35, 0.35, 0.35], (1, 0, 0), rng=rng, random_flip=True),
            oriented_splats(200, [0.35, 0.35, 0.35], (-1, 0, 0), rng=rng, random_flip=True),
            oriented_splats(200, [0.35, 0.35, 0.35], (0, 0, 1), rng=rng, random_flip=True),
            oriented_splats(200, [0.35, 0.35, 0.35], (0, 0, -1), rng=rng, random_flip=True),
        ]
        # Bright ceiling (0.95 > floor 0.70) at y = 3.0 with randomly flipped normals.
        n_ceil = 400
        p_ceil = np.column_stack([rng.uniform(-2.0, 2.0, n_ceil), np.full(n_ceil, 3.0), rng.uniform(-2.0, 2.0, n_ceil)])
        n_ceil_raw = tilted_normals((0.0, -1.0, 0.0), n_ceil, 5.0, rng) * rng.choice([-1.0, 1.0], n_ceil)[:, None]
        ceil_group = (
            np.tile(np.array([0.95, 0.95, 0.95], dtype=np.float32), (n_ceil, 1)),
            np.full(n_ceil, 0.9, dtype=np.float32),
            np.tile(np.array([-1.0, -4.0, -1.0], dtype=np.float32), (n_ceil, 1)),
            quats_from_y(n_ceil_raw),
            p_ceil.astype(np.float32),
        )
        self.write_room_ply(groups + [ceil_group])
        self.write_scene()

        key = self.run_placesheet()["measured"]["keyLight"]
        self.assertEqual(key, [0.0, 1.0, 0.0])

    def test_deterministic_place_json_bytes(self):
        rng = np.random.default_rng(77)
        groups = [
            oriented_splats(400, [0.80, 0.65, 0.50], (0, 1, 0), rng=rng, random_flip=True),
            oriented_splats(200, [0.70, 0.55, 0.40], (1, 0, 0), rng=rng, random_flip=True),
            oriented_splats(200, [0.20, 0.22, 0.25], (-1, 0, 0), rng=rng, random_flip=True),
            oriented_splats(200, [0.45, 0.42, 0.40], (0, 0, 1), rng=rng, random_flip=True),
            oriented_splats(200, [0.45, 0.42, 0.40], (0, 0, -1), rng=rng, random_flip=True),
        ]
        self.write_room_ply(groups)
        self.write_scene()

        self.run_placesheet()
        first_bytes = (self.proj / "src/place.json").read_bytes()
        self.run_placesheet()
        second_bytes = (self.proj / "src/place.json").read_bytes()
        self.assertEqual(first_bytes, second_bytes)

    def write_white_room(self, rng):
        """A gray floor and wall, a white patch on the wall, a bright yellow patch on the floor and a white floater cloud."""
        n_floor, n_wall, n_patch, n_cloud = 8000, 4000, 400, 400
        floor = np.column_stack([rng.uniform(-2.0, 2.0, n_floor), np.zeros(n_floor), rng.uniform(-2.0, 2.0, n_floor)])
        floor_rgb = np.repeat(np.clip(0.40 + rng.normal(0.0, 0.02, n_floor), 0.0, 1.0)[:, None], 3, axis=1)
        yellow = (np.abs(floor[:, 0] - 1.0) < 0.4) & (np.abs(floor[:, 2] - 1.0) < 0.4)
        floor_rgb[yellow] = [1.0, 1.0, 0.6]  # brighter than the white, but saturated
        wall = np.column_stack([np.full(n_wall, -3.0), rng.uniform(0.2, 2.2, n_wall), rng.uniform(-2.0, 2.0, n_wall)])
        wall_rgb = np.repeat(np.clip(0.45 + rng.normal(0.0, 0.02, n_wall), 0.0, 1.0)[:, None], 3, axis=1)
        extra = np.column_stack([np.full(n_patch, -3.0), rng.uniform(1.0, 1.6, n_patch), rng.uniform(-0.3, 0.3, n_patch)])
        wall = np.vstack([wall, extra])
        wall_rgb = np.vstack([wall_rgb, np.repeat([[0.45, 0.45, 0.45]], n_patch, axis=0)])
        in_patch = (np.abs(wall[:, 2]) < 0.3) & (wall[:, 1] > 1.0) & (wall[:, 1] < 1.6)
        wall_rgb[in_patch] = np.clip([0.9, 0.9, 0.88] + rng.normal(0.0, 0.01, (int(in_patch.sum()), 3)), 0.0, 1.0)
        # Eight whole 0.3 m cells, so no cell holds only a thin slice of the cloud.
        cloud = np.column_stack([rng.uniform(0.3, 0.9, n_cloud), rng.uniform(2.4, 3.0, n_cloud), rng.uniform(-0.3, 0.3, n_cloud)])
        cloud_rgb = np.full((n_cloud, 3), 0.98)

        xyz = np.vstack([floor, wall, cloud]).astype(np.float32)
        normals = np.vstack([
            np.tile([0.0, 1.0, 0.0], (n_floor, 1)),
            np.tile([1.0, 0.0, 0.0], (len(wall), 1)) * rng.choice([-1.0, 1.0], len(wall))[:, None],
            rng.normal(size=(n_cloud, 3)),
        ])
        rots = quats_from_y(normals)
        scales = np.tile(np.array([-1.0, -4.0, -1.0], dtype=np.float32), (len(xyz), 1))
        write_ply(self.proj / "public/scene.ply", np.vstack([floor_rgb, wall_rgb, cloud_rgb]), opacity=0.9,
                  scales=scales, rots=rots, xyz=xyz)
        self.write_scene()
        return wall_rgb[in_patch]

    def test_white_patch_level_and_normal(self):
        patch_rgb = self.write_white_room(np.random.default_rng(5))
        white = self.run_placesheet()["measured"]["white"]
        lum = float(np.mean(patch_rgb @ np.array([0.2126, 0.7152, 0.0722])))
        self.assertAlmostEqual(white["level"], lum, delta=0.05 * lum)
        normal = np.asarray(white["normal"], dtype=np.float64)
        angle = math.degrees(math.acos(float(np.clip(normal @ [1.0, 0.0, 0.0] / np.linalg.norm(normal), -1.0, 1.0))))
        self.assertLess(angle, 10.0)
        x, y, z = white["at"]
        self.assertAlmostEqual(x, -3.0, delta=0.05)
        self.assertTrue(1.0 <= y <= 1.6 and abs(z) <= 0.3, white["at"])

    def test_white_is_the_brightest_unclipped_wall_patch_not_a_light_or_a_clipped_spot(self):
        # Clipped: median luminance or any channel of the median color at 0.98 or more.
        rng = np.random.default_rng(17)
        groups = []

        def plane(count, rgb, normal, xyz, noise=0.01):
            colors = np.clip(np.asarray(rgb, dtype=np.float64) + rng.normal(0.0, noise, (count, 3)), 0.0, 1.0)
            normals = np.tile(np.asarray(normal, dtype=np.float64), (count, 1)) * rng.choice([-1.0, 1.0], count)[:, None]
            groups.append((np.asarray(xyz, dtype=np.float64), colors, normals))

        def u(lo, hi, count):
            return rng.uniform(lo, hi, count)

        full = np.full
        plane(8000, [0.40] * 3, [0, 1, 0], np.column_stack([u(-2, 2, 8000), np.zeros(8000), u(-2, 2, 8000)]))  # floor
        plane(6000, [0.30] * 3, [0, 1, 0], np.column_stack([u(-2, 2, 6000), full(6000, 3.0), u(-2, 2, 6000)]))  # ceiling
        for x in (-3.0, 3.0):  # gray side walls
            plane(4000, [0.45] * 3, [1, 0, 0], np.column_stack([full(4000, x), u(0.2, 2.2, 4000), u(-2, 2, 4000)]))
        # The white: 1 m2 of warm white paint on the west wall at 0.70.
        plane(1500, [0.72, 0.70, 0.66], [1, 0, 0], np.column_stack([full(1500, -3.0), u(0.7, 1.7, 1500), u(-0.5, 0.5, 1500)]))
        # 1 m2 clipped at 1.0 on the east wall, and a small clipped spot on the floor.
        plane(1500, [1.0] * 3, [1, 0, 0], np.column_stack([full(1500, 3.0), u(0.7, 1.7, 1500), u(-0.5, 0.5, 1500)]),
              noise=0.005)
        plane(300, [1.0] * 3, [0, 1, 0], np.column_stack([u(0.95, 1.15, 300), np.zeros(300), u(0.95, 1.15, 300)]),
              noise=0.005)
        # Brighter than the white and below 0.98 in luminance, but its red channel is clipped.
        plane(1500, [1.0, 0.95, 0.92], [1, 0, 0], np.column_stack([full(1500, 3.0), u(0.7, 1.7, 1500), u(1.0, 1.9, 1500)]),
              noise=0.005)
        # A bright 1 m2 ceiling panel, unclipped and brighter than the white, facing down.
        plane(1500, [0.95] * 3, [0, 1, 0], np.column_stack([u(-0.5, 0.5, 1500), full(1500, 3.0), u(-0.5, 0.5, 1500)]))

        xyz = np.vstack([g[0] for g in groups]).astype(np.float32)
        rgb = np.vstack([g[1] for g in groups])
        rots = quats_from_y(np.vstack([g[2] for g in groups]))
        scales = np.tile(np.array([-1.0, -4.0, -1.0], dtype=np.float32), (len(xyz), 1))
        write_ply(self.proj / "public/scene.ply", rgb, opacity=0.9, scales=scales, rots=rots, xyz=xyz)
        self.write_scene()

        white = self.run_placesheet()["measured"]["white"]
        paint = np.array([0.72, 0.70, 0.66])
        level = float(paint @ np.array([0.2126, 0.7152, 0.0722]))
        self.assertAlmostEqual(white["level"], level, delta=0.05 * level)
        for got, want in zip(white["rgb"], paint):
            self.assertAlmostEqual(got, want, delta=0.05 * want)
        self.assertAlmostEqual(white["level"], float(np.asarray(white["rgb"]) @ np.array([0.2126, 0.7152, 0.0722])),
                               delta=1e-3)
        normal = np.asarray(white["normal"], dtype=np.float64)
        self.assertLess(math.degrees(math.acos(float(np.clip(normal[0] / np.linalg.norm(normal), -1.0, 1.0)))), 10.0)
        x, y, z = white["at"]
        self.assertAlmostEqual(x, -3.0, delta=0.05)
        self.assertTrue(0.7 <= y <= 1.7 and abs(z) <= 0.5, white["at"])
        found = re.search(r"median (\d\.\d+) of a (\d+\.\d+) m2 patch", self.stdout)
        self.assertIsNotNone(found, self.stdout)
        self.assertAlmostEqual(float(found.group(1)), level, delta=0.05 * level)
        self.assertTrue(0.8 <= float(found.group(2)) <= 1.4, found.group(0))

    def test_whites_list_local_whites_under_different_light_with_their_clipping(self):
        rng = np.random.default_rng(23)
        n_floor, n_patch = 16000, 1500
        floor = np.column_stack([rng.uniform(-8.0, 8.0, n_floor), np.zeros(n_floor), rng.uniform(-2.0, 2.0, n_floor)])
        # Shade on the left (0.2), sun on the right (0.3).
        floor_rgb = np.repeat(np.where(floor[:, 0] < 0.0, 0.2, 0.3)[:, None], 3, axis=1)
        shade = np.column_stack([rng.uniform(-5.5, -4.5, n_patch), np.zeros(n_patch), rng.uniform(-0.5, 0.5, n_patch)])
        sun = np.column_stack([rng.uniform(4.5, 5.5, n_patch), np.zeros(n_patch), rng.uniform(-0.5, 0.5, n_patch)])
        rgb = np.vstack([floor_rgb, np.full((n_patch, 3), 0.5), np.full((n_patch, 3), 1.0)])
        rgb = np.clip(rgb + rng.normal(0.0, 0.005, rgb.shape), 0.0, 1.0)
        xyz = np.vstack([floor, shade, sun]).astype(np.float32)
        rots = quats_from_y(np.tile([0.0, 1.0, 0.0], (len(xyz), 1)) * rng.choice([-1.0, 1.0], len(xyz))[:, None])
        scales = np.tile(np.array([-1.0, -4.0, -1.0], dtype=np.float32), (len(xyz), 1))
        write_ply(self.proj / "public/scene.ply", rgb, opacity=0.9, scales=scales, rots=rots, xyz=xyz)
        self.write_scene()

        measured = self.run_placesheet()["measured"]
        whites = sorted(measured["whites"], key=lambda w: w["at"][0])
        self.assertEqual(len(whites), 2, whites)
        shaded, sunlit = whites
        self.assertEqual([shaded["clipped"], sunlit["clipped"]], [False, True])
        self.assertAlmostEqual(shaded["level"], 0.5, delta=0.025)
        self.assertGreaterEqual(sunlit["level"], 0.98)
        for white, x in ((shaded, -5.0), (sunlit, 5.0)):
            self.assertEqual(set(white), {"rgb", "level", "at", "normal", "area", "clipped"})
            self.assertAlmostEqual(white["at"][0], x, delta=0.3)
            self.assertAlmostEqual(white["normal"][1], 1.0, delta=0.02)
            self.assertTrue(0.8 <= white["area"] <= 1.4, white)
        # The plain floors are not whites; `white` stays the best patch, unclipped first.
        self.assertEqual(measured["white"]["at"], shaded["at"])
        self.assertIn("whites: 2 patches (1 clipped)", self.stdout)

    def write_patches(self, rng, planes):
        """Planes of splats: (count, rgb, normal, xyz) each, with normals randomly flipped as a capture has them."""
        xyz = np.vstack([np.asarray(q[3], dtype=np.float64) for q in planes]).astype(np.float32)
        rgb = np.vstack([np.clip(np.asarray(q[1], dtype=np.float64) + rng.normal(0.0, 0.005, (q[0], 3)), 0.0, 1.0)
                         for q in planes])
        normals = np.vstack([np.tile(np.asarray(q[2], dtype=np.float64), (q[0], 1)) for q in planes])
        rots = quats_from_y(normals * rng.choice([-1.0, 1.0], len(normals))[:, None])
        scales = np.tile(np.array([-1.0, -4.0, -1.0], dtype=np.float32), (len(xyz), 1))
        write_ply(self.proj / "public/scene.ply", rgb, opacity=0.9, scales=scales, rots=rots, xyz=xyz)
        self.write_scene()

    def test_whites_include_a_uniform_white_tiled_wall_beside_an_equally_bright_ceiling(self):
        rng = np.random.default_rng(31)
        u = rng.uniform
        self.write_patches(rng, [
            (8000, [0.35] * 3, [0, 1, 0], np.column_stack([u(-2, 2, 8000), np.zeros(8000), u(-6, 6, 8000)])),  # floor
            (12000, [0.88] * 3, [0, 1, 0], np.column_stack([u(-2, 2, 12000), np.full(12000, 3.0), u(-6, 6, 12000)])),
            # The tiled wall: 2.8 m x 12 m of white at 0.88, as bright as the ceiling over it.
            (9000, [0.88, 0.88, 0.86], [1, 0, 0],
             np.column_stack([np.full(9000, -2.0), u(0.1, 2.9, 9000), u(-6, 6, 9000)])),
        ])
        measured = self.run_placesheet()["measured"]
        walls = [w for w in measured["whites"] if abs(w["normal"][0]) > 0.9]
        self.assertTrue(walls, measured["whites"])
        self.assertAlmostEqual(walls[0]["level"], 0.88, delta=0.03)
        self.assertAlmostEqual(walls[0]["at"][0], -2.0, delta=0.05)
        self.assertFalse(walls[0]["clipped"])
        # The ceiling faces down and the floor is gray: neither is a white.
        self.assertTrue(all(w["normal"][0] > 0.9 for w in measured["whites"]), measured["whites"])

    def test_whites_leave_out_gray_below_0_7_of_the_best_white_and_keep_clipped_stripes(self):
        rng = np.random.default_rng(37)
        u = rng.uniform

        def floor_patch(count, rgb, x0, z0):
            return (count, rgb, [0, 1, 0], np.column_stack([u(x0 - 0.5, x0 + 0.5, count), np.zeros(count),
                                                            u(z0 - 0.5, z0 + 0.5, count)]))

        self.write_patches(rng, [
            (16000, [0.2] * 3, [0, 1, 0], np.column_stack([u(-8, 8, 16000), np.zeros(16000), u(-4, 4, 16000)])),
            floor_patch(1500, [0.94] * 3, -5.0, 0.0),   # the best white
            floor_patch(1500, [0.58] * 3, 5.0, 0.0),    # gray: under 0.7 x 0.94
            floor_patch(1500, [1.0] * 3, 0.0, 2.5),     # a sunlit stripe, clipped
        ])
        measured = self.run_placesheet()["measured"]
        self.assertAlmostEqual(measured["white"]["level"], 0.94, delta=0.02)
        found = sorted(measured["whites"], key=lambda w: w["at"][0])
        self.assertEqual(len(found), 2, found)
        for white, (x, z, clipped) in zip(found, [(-5.0, 0.0, False), (0.0, 2.5, True)]):
            self.assertAlmostEqual(white["at"][0], x, delta=0.3)
            self.assertAlmostEqual(white["at"][2], z, delta=0.3)
            self.assertIs(white["clipped"], clipped)

    def test_within_3_m_the_brighter_white_is_listed_not_the_larger_beige_one(self):
        rng = np.random.default_rng(41)
        u = rng.uniform
        self.write_patches(rng, [
            (8000, [0.3] * 3, [0, 1, 0], np.column_stack([u(-2, 2, 8000), np.zeros(8000), u(-6, 6, 8000)])),  # floor
            (6000, [0.4] * 3, [1, 0, 0], np.column_stack([np.full(6000, -2.0), u(0.1, 2.9, 6000), u(-6, 6, 6000)])),
            # On that wall, centers 2.85 m apart: a larger beige panel (warm, 0.82) and a white tiled panel (0.89).
            (5000, [0.85, 0.82, 0.77], [1, 0, 0],
             np.column_stack([np.full(5000, -2.0), u(0.6, 2.4, 5000), u(-2.4, -0.5, 5000)])),
            (3500, [0.9, 0.89, 0.85], [1, 0, 0],
             np.column_stack([np.full(3500, -2.0), u(0.8, 2.2, 3500), u(0.6, 2.2, 3500)])),
        ])
        walls = [w for w in self.run_placesheet()["measured"]["whites"] if abs(w["normal"][0]) > 0.9]
        self.assertEqual(len(walls), 1, walls)
        self.assertAlmostEqual(walls[0]["level"], 0.885, delta=0.02)
        self.assertAlmostEqual(walls[0]["at"][2], 1.4, delta=0.3)

    def test_white_null_without_a_flat_low_saturation_patch(self):
        rng = np.random.default_rng(9)
        cloud = rng.uniform(-1.0, 1.0, (3000, 3))
        rgb = np.tile([0.95, 0.95, 0.95], (3000, 1))
        write_ply(self.proj / "public/scene.ply", rgb, opacity=0.9, rots=quats_from_y(rng.normal(size=(3000, 3))), xyz=cloud)
        self.write_scene()
        measured = self.run_placesheet()["measured"]
        self.assertIsNone(measured["white"])
        self.assertEqual(measured["whites"], [])
        self.assertEqual(list(measured), ["palette", "brightness", "kelvin", "keyLight", "white", "whites"])

    def test_place_flag_selects_named_place(self):
        write_ply(self.proj / "public/first.ply", np.tile([0.2, 0.2, 0.2], (200, 1)), opacity=0.9)
        write_ply(self.proj / "public/second.ply", np.tile([0.8, 0.8, 0.8], (200, 1)), opacity=0.9)
        self.write_scene(
            ply_rel="public/first.ply",
            extra={
                "name": "entry",
                "places": [
                    {
                        "name": "courtyard",
                        "ply": "public/second.ply",
                        "scale": 1.0,
                        "flipX": False,
                        "rot": [0.0, 0.0, 0.0],
                        "floor": 0.0,
                        "room": {"C": [0.0, 0.0], "A": [1.0, 0.0], "N": [0.0, 1.0]},
                    }
                ],
            },
        )

        place = self.run_placesheet("--place", "courtyard")
        self.assertAlmostEqual(place["measured"]["brightness"], 0.8, delta=0.02)


if __name__ == "__main__":
    unittest.main()
