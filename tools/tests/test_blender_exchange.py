import copy
import importlib.util
import json
import math
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
MODULE = ROOT / "blender/splat_walkthrough_link/exchange.py"
SAMPLE = ROOT / "review/test/contract/exchange.json"
spec = importlib.util.spec_from_file_location("splat_walkthrough_exchange", MODULE)
ex = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ex)


def f32(x):
    return struct.unpack("f", struct.pack("f", x))[0]


def moves(doc):
    """What an add-on reads back when nothing was moved."""
    return ex.positions(doc), [dict(s) for s in ex.strips(doc)]


def matmul(a, b):
    return [[sum(a[i][k] * b[k][j] for k in range(len(b))) for j in range(len(b[0]))] for i in range(len(a))]


def quat_matrix(w, x, y, z):
    return [
        [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
        [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
        [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
    ]


class BlenderExchangeTests(unittest.TestCase):
    def setUp(self):
        self.doc = ex.load(SAMPLE)

    def field(self, doc, which, name, path):
        found = [f for f in doc["fields"] if f["ref"]["list"] == which and name in (f["ref"].get("index"), f["ref"].get("name")) and f["path"] == path]
        self.assertEqual(len(found), 1, (which, name, path))
        return found[0]

    def changed(self, doc):
        return {(f["ref"]["list"], f["ref"].get("name", f["ref"].get("index")), *f["path"]): (f["base"], f["value"]) for f in doc["fields"] if "base" in f}

    def close(self, a, b, within=1e-9):
        self.assertEqual(len(a), len(b))
        for x, y in zip(a, b):
            self.assertAlmostEqual(x, y, delta=within)

    def test_nothing_moved_gives_the_same_document_also_through_32_bit_floats(self):
        before = copy.deepcopy(self.doc)
        positions, frames = moves(self.doc)
        self.assertEqual(ex.apply_moves(self.doc, positions, frames, []), before)
        single = [{**p, "location": [f32(c) for c in p["location"]]} for p in positions]
        numbers = [{"object": "x", "ref": f["ref"], "path": f["path"], "value": f["value"]} for f in self.doc["fields"]]
        self.assertEqual(ex.apply_moves(self.doc, single, frames, numbers), before)
        self.assertEqual(self.doc, before)

    def test_axes_and_quaternions(self):
        self.assertEqual(ex.to_blender([1, 2, 3]), [1, -3, 2])
        self.assertEqual(ex.from_blender([1, -3, 2]), [1, 2, 3])
        h = math.sqrt(0.5)
        self.close(ex.quat_to_blender([0, 0, 0, 1]), [h, h, 0, 0])  # level, looking along our -Z: Blender's +Y
        turn = [[1, 0, 0], [0, 0, -1], [0, 1, 0]]
        n = math.sqrt(0.1 ** 2 + 0.7 ** 2 + 0.2 ** 2 + 0.5 ** 2)
        x, y, z, w = (c / n for c in (0.1, -0.7, 0.2, 0.5))
        want = matmul(turn, quat_matrix(w, x, y, z))
        for got, row in zip(quat_matrix(*ex.quat_to_blender([x, y, z, w])), want):
            self.close(got, row)

    def test_the_scan_matrix_is_row_major_and_z_up(self):
        doc = copy.deepcopy(self.doc)
        # column-major: scale 2, then 5 along x, 6 up and 7 along z
        doc["scan"]["matrix"] = [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 5, 6, 7, 1]
        m = ex.scan_matrix(doc)
        self.assertEqual(m, [[2, 0, 0, 5], [0, 0, -2, -7], [0, 2, 0, 6], [0, 0, 0, 1]])
        point = [row[0] for row in matmul(m, [[1], [1], [1], [1]])]
        self.assertEqual(point[:3], ex.to_blender([2 + 5, 2 + 6, 2 + 7]))

    def test_rounded_room_axes_come_back(self):
        room = {"C": [1.25, -3.5], "A": [0.7034, -0.7108], "N": [0.7108, 0.7034]}
        for u, v in ((3.0, -45.0), (-60.0, -25.0), (0.0, 0.0)):
            self.close(ex.world_to_room(room, *ex.room_to_world(room, u, v)), (u, v), 1e-6)
        with self.assertRaises(ex.ExchangeError):
            ex.world_to_room({"C": [0, 0], "A": [1, 2], "N": [2, 4]}, 1, 1)

    def test_a_moved_waypoint_and_subject_change_only_their_own_numbers(self):
        positions, frames = moves(self.doc)
        for p in positions:
            if p["ref"] == {"list": "PATH", "index": 1}:
                p["location"] = [p["location"][0] + 0.2, p["location"][1], p["location"][2] + 3]  # a height means nothing on a waypoint
            if p["ref"] == {"list": "SUBJ", "name": "frame"}:
                p["location"] = ex.to_blender([2.4, 1.65, -1.94])
        out = ex.apply_moves(self.doc, positions, frames, [{"object": "Waypoint 2", "ref": {"list": "PATH", "index": 2}, "path": ["speed"], "value": 0.7}])
        self.assertEqual(self.changed(out), {("PATH", 1, "u"): (1.5, 1.7), ("SUBJ", "frame", "y"): (1.4, 1.65), ("PATH", 2, "speed"): (0.55, 0.7)})
        for f in out["fields"]:
            f["value"] = f.pop("base", f["value"])
        self.assertEqual(out, self.doc)

    def test_strips_are_whole_frames_and_do_not_overlap_in_a_channel(self):
        strips = ex.strips(self.doc)
        self.assertEqual(len(strips), sum(len(r["entries"]) for r in self.doc["rows"]))
        self.assertTrue(all(isinstance(s["first"], int) and s["last"] > s["first"] for s in strips))
        look = next(s for s in strips if s["row"] == "looks" and s["entry"] == 0)  # 0.01 s long
        self.assertEqual((look["first"], look["last"], look["label"]), (0, 1, "ahead"))
        rows = {}
        for s in strips:
            rows.setdefault(s["channel"], set()).add(s["row"])
            for other in strips:
                if other is not s and other["channel"] == s["channel"]:
                    self.assertTrue(s["last"] <= other["first"] or other["last"] <= s["first"], (s, other))
        self.assertTrue(all(len(r) == 1 for r in rows.values()))

    def move(self, row, entry, start, end, doc=None):
        doc = doc or self.doc
        positions, frames = moves(doc)
        strip = next(s for s in frames if s["row"] == row and s["entry"] == entry)
        strip["first"] += start
        strip["last"] += end
        return ex.apply_moves(doc, positions, frames, [])

    def test_a_moved_strip_adds_the_difference(self):
        # tied to a stop: only the offset changes
        self.assertEqual(self.changed(self.move("looks", 1, 12, 12)), {("LOOKS", 1, "o"): (0.3, 0.7)})
        # a stored end moves with its start, and alone when only the end is dragged
        self.assertEqual(self.changed(self.move("graphics", 1, 12, 12)), {("GFX", "Pedestal label", "t0"): (1, 1.4), ("GFX", "Pedestal label", "until"): (6, 6.4)})
        self.assertEqual(self.changed(self.move("graphics", 1, 0, -15)), {("GFX", "Pedestal label", "until"): (6, 5.5)})
        self.assertEqual(self.changed(self.move("portals", 1, 0, 6)), {("PORTAL_KEYS", 0, "close", "o"): (4, 4.2)})
        # a time between two frames keeps what it has beyond the difference
        doc = copy.deepcopy(self.doc)
        self.field(doc, "LOOKS", 1, ["o"])["value"] = 0.317
        self.assertEqual(self.changed(self.move("graphics", 0, 3, 3, doc)), {("GFX", "Hanging sign", "t0"): (2, 2.1)})
        self.assertEqual(self.changed(self.move("looks", 1, 3, 3, doc)), {("LOOKS", 1, "o"): (0.317, 0.417)})

    def test_what_cannot_be_moved_is_refused_by_name(self):
        for args, why in (
            (("steps", 0, 3, 3), "cannot be moved"),
            (("graphics", 2, 3, 3), "wakes"),
            (("effects", 3, 3, 3), "belongs to a graphic"),
            (("looks", 1, 0, 5), "end"),
            (("portals", 1, 4, 4), "start"),
        ):
            with self.assertRaisesRegex(ex.ExchangeError, why):
                self.move(*args)
        positions, frames = moves(self.doc)
        for s in frames:
            if s["row"] == "portals" and s["entry"] == 1:
                s["last"] += 3
            if s["row"] == "portals" and s["entry"] == 2:
                s["first"] += 5
                s["last"] += 5
        with self.assertRaisesRegex(ex.ExchangeError, "two different values"):
            ex.apply_moves(self.doc, positions, frames, [])
        doc = copy.deepcopy(self.doc)
        self.field(doc, "PATH", 1, ["u"]).update(edit=False, why="PATH needs an array literal.")
        positions, frames = moves(doc)
        positions[1]["location"][0] += 1
        with self.assertRaisesRegex(ex.ExchangeError, "Waypoint 1.*array literal"):
            ex.apply_moves(doc, positions, frames, [])

    def test_a_copied_a_deleted_and_an_unknown_object_are_named(self):
        positions, frames = moves(self.doc)
        cases = (
            (positions + [{**positions[1], "object": "Waypoint 1.001"}], frames, "Waypoint 1.001"),
            (positions[:1] + positions[2:], frames, "Waypoint 1"),
            (positions + [{"object": "Cube", "ref": {"list": "PATH", "index": 9}, "location": [0, 0, 0]}], frames, "Cube"),
            (positions, frames + [{**frames[0], "object": "copy"}], "copy"),
            (positions, frames[1:], "stop 0"),
            (positions, frames[1:] + [{**frames[0], "row": "none", "object": "lost"}], "lost"),
            ([{**positions[0], "location": [float("nan"), 0, 0]}] + positions[1:], frames, "Waypoint 0"),
        )
        for pos, strips, name in cases:
            with self.assertRaisesRegex(ex.ExchangeError, name):
                ex.apply_moves(self.doc, pos, strips, [])
        for path, value in ((["dwell"], "2"), (["dwell"], True), (["dwell"], math.inf), (["dwell"], None), (["a"], 1)):
            with self.assertRaisesRegex(ex.ExchangeError, "panel"):
                ex.apply_moves(self.doc, positions, frames, [{"object": "panel", "ref": {"list": "PATH", "index": 1}, "path": path, "value": value}])

    def test_reading_is_strict_and_writing_keeps_the_numbers(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "back.json"
            ex.save(self.doc, path)
            data = path.read_bytes()
            self.assertTrue(data.endswith(b"\n") and b"\r" not in data)
            self.assertEqual(ex.load(path), self.doc)
            self.assertEqual([p.name for p in Path(temp).iterdir()], ["back.json"])
            text = SAMPLE.read_text(encoding="utf-8")
            for bad in (
                "{", "[]", '{"format": "other"}',
                text.replace('"version": 1', '"version": 2'),
                text.replace('"value":1.5', '"value":NaN', 1),
                text.replace('"value":1.5', '"value":1e999', 1),
                text.replace('"value":1.5', '"value":"1.5"', 1),
                text.replace('"value":1.5', '"value":1.5,"value":2', 1),
                text.replace('"value":1.5', '"value":1.5,"__proto__":{}', 1),
                text.replace('"list":"PATH"', '"list":"BACKGROUND"', 1),
                text.replace('"index":1},"path":["u"]', '"index":0},"path":["u"]', 1),
                text.replace('"start":0', '"start":9999', 1).replace('"start":18', '"start":9999', 1),
                text.replace('"fps":30', '"fps":0'),
            ):
                self.assertNotEqual(bad, text)
                path.write_text(bad, encoding="utf-8")
                with self.assertRaises(ex.ExchangeError, msg=bad[:80]):
                    ex.load(path)

    def test_failed_open_and_scan_remove_only_new_unused_data(self):
        code = """
import sys, runpy
from pathlib import Path
from unittest.mock import Mock
for name in ['bpy','bpy.props','bpy_extras.io_utils','mathutils','link']:
    sys.modules[name] = Mock()
bpy = sys.modules['bpy']
bpy.utils.register_classes_factory.return_value = (None, None)
bpy.types.Operator = bpy.types.Panel = type('Base', (), {})
helpers = sys.modules['bpy_extras.io_utils']
helpers.ImportHelper = helpers.ExportHelper = type('Helper', (), {})
scene = runpy.run_path(sys.argv[1], run_name='link.scene')
class Scene(dict):
    objects = []
class Block:
    users = 0
old = Block()
data = bpy.data
data.actions, data.cameras, data.pointclouds = [old], [old], [old]
data.scenes.new.side_effect = lambda name: Scene()
data.texts.new.return_value.as_string.return_value = '{}'
def fail_camera(*args):
    data.cameras.append(Block())
    data.actions.append(Block())
    raise RuntimeError('camera')
def fail_scan(**kwargs):
    data.pointclouds.append(Block())
    raise RuntimeError('scan')
bpy.ops.wm.ply_import.side_effect = fail_scan
open_film = scene['open_film']
open_film.__globals__.update(_validate=lambda doc:([],[]), _set_clock=lambda *args:None,
    _reference_camera=fail_camera, _document=lambda walk:{'scan':{'file':'scan.ply'}})
scene['ex'].load.return_value = {'film':{}}
for fn, obj, file, reason in [(open_film,Mock(),'film.json','camera'),(scene['load_scan'],Scene(),'scan.ply','scan')]:
    try:
        fn(obj, Path.cwd()/file)
    except RuntimeError as e:
        assert str(e) == reason
    else:
        raise AssertionError('did not fail')
    assert data.actions == data.cameras == data.pointclouds == [old]
"""
        result = subprocess.run([sys.executable, "-I", "-B", "-c", code, MODULE.with_name("scene.py")],
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_it_loads_on_its_own_without_blender(self):
        code = "import importlib.util, sys; s = importlib.util.spec_from_file_location('x', sys.argv[1]); m = importlib.util.module_from_spec(s); " \
               "s.loader.exec_module(m); m.load(sys.argv[2]); print('bpy' in sys.modules)"
        done = subprocess.run([sys.executable, "-I", "-B", "-c", code, str(MODULE), str(SAMPLE)], capture_output=True, text=True, timeout=60)
        self.assertEqual((done.returncode, done.stdout.strip()), (0, "False"), done.stderr)

    def test_send_back_publishes_a_complete_file_only_once(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "exchange.returned.json"
            ex.save(self.doc, path, replace=False)
            self.assertEqual(ex.load(path), self.doc)
            modified = self.move("looks", 1, 12, 12)
            with self.assertRaises(FileExistsError):
                ex.save(modified, path, replace=False)
            self.assertEqual(ex.load(path), self.doc)
            self.assertEqual(list(Path(temp).iterdir()), [path])

    @unittest.skipUnless(shutil.which("node") and (ROOT / "review/node_modules/typescript").exists(), "needs node and review's npm ci")
    def test_the_importer_takes_exactly_what_python_changed(self):
        positions, frames = moves(self.doc)
        positions[1]["location"][0] = f32(positions[1]["location"][0] + 0.2)
        for s in frames:
            if s["row"] in ("looks", "graphics") and s["entry"] == 1:
                s["first"] += 12
                s["last"] += 12
        numbers = [{"object": "Lean 0", "ref": {"list": "LEANS", "index": 0}, "path": ["hold"], "value": 0.8}]
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "returned.json"
            ex.save(ex.apply_moves(self.doc, positions, frames, numbers), path)
            code = "import { readFileSync } from 'node:fs'; const [url, a, b] = process.argv.slice(1); const { planImport } = await import(url);" \
                   "const read = (f) => JSON.parse(readFileSync(f, 'utf8')); console.log(JSON.stringify(planImport(read(a), read(b))));"
            done = subprocess.run(["node", "--input-type=module", "-e", code, (ROOT / "review/src/exchange.mts").as_uri(), str(SAMPLE), str(path)],
                                  capture_output=True, text=True, encoding="utf-8", timeout=60)
        self.assertEqual(done.returncode, 0, done.stderr)
        plan = json.loads(done.stdout)
        self.assertEqual((plan["refusals"], plan["conflicts"], plan["ignored"]), ([], [], []))
        self.assertEqual([c["line"] for c in plan["changes"]], [
            "PATH[1] u 1.5 -> 1.7",
            "LOOKS[1] o 0.3 -> 0.7",
            "LEANS[0] hold 0.3 -> 0.8",
            'GFX[1] "Pedestal label" t0 1 -> 1.4',
            'GFX[1] "Pedestal label" until 6 -> 6.4',
        ])


if __name__ == "__main__":
    unittest.main()
