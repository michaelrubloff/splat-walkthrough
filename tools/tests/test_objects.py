"""Small, isolated Queensboro Plaza and Chambers Street surveys."""
from contextlib import redirect_stderr, redirect_stdout
import gc
import importlib.abc
import importlib.util
from io import StringIO
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import numpy as np


ROOT = Path(__file__).resolve().parents[2]
BLUE = [.15, .26, .82]
RED = [.82, .23, .14]
GRAY = [.55, .55, .55]
MODULES = ("scene", "stairs", "placesheet", "objects_views", "objects_propose", "objects")
CODE = {name: compile((ROOT / "core/tools" / f"{name}.py").read_bytes(), f"{name}.py", "exec") for name in MODULES}


class Tools(importlib.abc.MetaPathFinder, importlib.abc.Loader):
    """Import a project's copies of the tools from code compiled once."""
    def __init__(self, folder):
        self.folder = folder

    def find_spec(self, name, path=None, target=None):
        return importlib.util.spec_from_loader(name, self) if name in CODE else None

    def exec_module(self, module):
        module.__file__ = str(self.folder / f"{module.__name__}.py")
        exec(CODE[module.__name__], module.__dict__)


def ply(path, samples, sh=False):
    props = "x y z f_dc_0 f_dc_1 f_dc_2 opacity scale_0 scale_1 scale_2".split()
    if sh:
        props += [f"f_rest_{i}" for i in range(9)]
    data = np.zeros((len(samples), len(props)), "<f4")
    data[:, :3] = samples[:, [0, 2, 1]]  # room U,V,height to capture x,y,z for the first place
    data[:, 3:6] = (samples[:, 3:6] - .5) / .2820948
    data[:, 6] = samples[:, 6] if samples.shape[1] > 6 else 4
    data[:, 7:10] = -4
    if sh:
        data[:, 12::3] = samples[:, 7, None]
    header = f"ply\nformat binary_little_endian 1.0\nelement vertex {len(data)}\n"
    header += "".join(f"property float {p}\n" for p in props) + "end_header\n"
    path.write_bytes(header.encode() + data.tobytes())


class Project(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.addCleanup(gc.collect)  # Windows cannot delete a mapped scan.
        self.root = Path(temp.name)
        self.env = dict(os.environ, SPLAT_CACHE=str(self.root / "cache"), OPENBLAS_NUM_THREADS="1")
        for folder in ("tools/out", "src/generated", "public"):
            (self.root / folder).mkdir(parents=True)
        self.cfg = dict(name="Queensboro Plaza", ply="public/scene.ply", scale=1, floor=0,
                        places=[dict(name="Chambers Street", ply="public/chambers.ply", scale=2, floor=.2,
                                     flipX=True, room=dict(C=[1, 2], A=[0, 1], N=[-1, 0]))])
        self.write("src/scene.json", self.cfg)
        self.scan = self.root / "public/scene.ply"
        self.file = self.root / "src/objects.json"
        self.points = np.array([[u, v, h, *BLUE] for u in (1, 2) for v in (.2, .6) for h in (.1, .9)])
        ply(self.scan, self.points)
        ply(self.root / "public/chambers.ply", self.points)

    def write(self, path, data):
        (self.root / path).write_bytes(json.dumps(data).encode())

    def read(self, path="src/objects.json"):
        return json.loads((self.root / path).read_bytes())

    def finish(self, code, out, err, fail):
        self.assertEqual(code != 0, fail, err + out)
        self.assertLessEqual(len(out.splitlines()), 30)
        return err if fail else out

    def install_tools(self):
        for name in MODULES:
            shutil.copy2(ROOT / "core/tools" / f"{name}.py", self.root / "tools")

    def process(self, *args, fail=False):
        """A real interpreter. Use it for what only a new process can show."""
        self.install_tools()
        result = subprocess.run([sys.executable, "-I", *args], cwd=self.root, env=self.env,
                                text=True, capture_output=True, timeout=60)
        return self.finish(result.returncode, result.stdout, result.stderr, fail)

    def fresh(self, argv, body):
        """Run new imports of the project's modules here, without paying for another numpy and scipy import."""
        out, err, code = StringIO(), StringIO(), 0
        folder, tools = os.getcwd(), self.root / "tools"
        saved = {name: sys.modules.pop(name) for name in MODULES if name in sys.modules}
        with (patch.dict(os.environ, self.env), patch.object(sys, "path", sys.path.copy()),
              patch.object(sys, "meta_path", [Tools(tools), *sys.meta_path]), patch.object(sys, "argv", argv),
              redirect_stdout(out), redirect_stderr(err)):
            os.chdir(self.root)
            try:
                exec(body, dict(__name__="__main__", __file__=str(tools / "objects.py"), np=np, sys=sys))
            except SystemExit as exc:
                code = exc.code or 0
                if isinstance(code, str):
                    err.write(code)
            finally:
                os.chdir(folder)
                for name in MODULES:
                    sys.modules.pop(name, None)
                sys.modules.update(saved)
        return code, out.getvalue(), err.getvalue()

    def cli(self, *args, fail=False):
        return self.finish(*self.fresh(["objects.py", *args], CODE["objects"]), fail)

    def script(self, body):
        self.finish(*self.fresh(["-c"], "import objects as o\n" + body), False)

    def inventory(self):
        self.script("""
doc = o.load()
doc.update(extra="keep", places={"0": dict(o.place_record(0), extra=42)})
cloud = o.Cloud(0)
entry = dict(id="bench", number=1, name="bench", kind="thing", place=0, words=[], extra=True,
             confidence=dict(name="seen", position=.9), state="ok", selection=None, note="")
shape = o.measure(cloud, np.arange(len(cloud.points)), entry)
entry["confirmed"] = dict(by="user", at="2026-12-24", digest=o.confirmation_digest(entry))
doc["objects"].append(entry)
o.save(doc, {"bench": shape})
""")


class FileTests(Project):
    def test_two_frames_and_flip(self):
        self.script("""
for k, room, world in [(1, [-2.4, -1, -.4], [2, -.4, -.4]), (0, [1, .2, .1], [1, .1, .2])]:
    np.testing.assert_allclose(o.room_to_world(k, room), world, atol=1e-6)
    np.testing.assert_allclose(o.world_to_room(k, world), room, atol=1e-6)
    np.testing.assert_allclose(o.Cloud(k).points[0], room, atol=1e-6)
""")

    def test_scale_moves_shape_and_keeps_yes_and_extensions(self):
        self.inventory()
        old = self.read()["objects"][0]
        self.cfg.update(scale=1.5, floor=.1, room=dict(C=[1, 2], A=[0, 1], N=[-1, 0]))
        self.write("src/scene.json", self.cfg)
        self.assertIn("1 moved", self.cli("check"))
        doc = self.read()
        entry, = doc["objects"]
        np.testing.assert_allclose(entry["at"]["room"], [-1.4, -1.25, .65], atol=.001)
        np.testing.assert_allclose(entry["size"], [1.5, .6, 1.2], atol=.001)
        self.assertEqual((doc["extra"], doc["places"]["0"]["extra"], entry["extra"]), ("keep", 42, True))
        self.assertNotEqual(entry["confirmed"]["digest"], old["confirmed"]["digest"])
        self.assertNotEqual(entry["shape"]["digest"], old["shape"]["digest"])
        self.script("""
e, = o.load()["objects"]
assert o.confirmation_digest(e) == e["confirmed"]["digest"]
assert len(o.members(o.Cloud(0).points, o.read_shape(e))) == 8
""")

    def test_command_line(self):
        self.inventory()
        self.assertIn("bench", self.process("tools/objects.py", "list"))
        self.assertRegex(self.process("tools/objects.py", "subject", "none", fail=True), "^objects: no matching id")

    def test_scan_change_compares_cells_and_color(self):
        self.inventory()
        ply(self.scan, np.repeat(self.points[::-1], 2, axis=0))
        self.assertIn("1 carried", self.cli("check"))
        entry, = self.read()["objects"]
        self.assertEqual(entry["state"], "carried")
        self.assertIsNone(entry["confirmed"])
        self.points[:, 3:] = RED
        ply(self.scan, self.points)
        self.assertIn("1 look", self.cli("check"))
        self.assertGreater(self.read()["objects"][0]["colors"][0]["rgb"][0], .8)
        ply(self.scan, self.points[:3])
        self.assertIn("1 look", self.cli("check"))

    def test_newer_version_refused(self):
        self.write(self.file, dict(format="splat-walkthrough-objects", version=2))
        self.assertIn("version 2", self.cli("check", fail=True))

    def test_failed_last_rename_keeps_old_shape_readable(self):
        self.inventory()
        self.script("""
from unittest.mock import patch
import os
doc = o.load()
entry, = doc["objects"]
old = o.read_shape(entry)
cloud = o.Cloud(0)
shape = o.measure(cloud, np.arange(4), entry)
replace = os.replace
def refuse(src, dest):
    if str(dest).endswith("objects.json"):
        raise OSError("simulated failure")
    replace(src, dest)
with patch("os.replace", refuse):
    try:
        o.save(doc, {"bench": shape})
    except OSError:
        pass
    else:
        assert False
assert o.read_shape(o.load()["objects"][0]) == old
""")


CAMERA = dict(x=0, h=1.5, z=-4, yaw=90, pitch=0, hfov=90)
BOXES = [([-1.6, .5, .5], [1.2, .6, 1], 0, BLUE),
         ([.3, 1.4, .35], [1.5, .5, .7], 30, RED),
         ([2, .1, .9], [.8, .4, 1.8], 90, [.2, .7, .3])]


def rectangle(center, size, yaw, color, step=.02):
    """Surface lattice of a box or a single plane in room coordinates."""
    axes = [np.linspace(-d/2, d/2, int(np.ceil(d/step))+1) for d in size]
    faces = []
    for i, axis in enumerate(axes):
        if 0 in size and size[i]:
            continue
        for end in np.unique(axis[[0, -1]]):
            face = axes.copy()
            face[i] = [end]
            faces.append(np.stack(np.meshgrid(*face), -1).reshape(-1, 3))
    p = np.vstack(faces)
    c, s = np.cos(np.radians(yaw)), np.sin(np.radians(yaw))
    p[:, :2] = p[:, :2] @ [[c, s], [-s, c]]
    return np.column_stack([p + center, np.broadcast_to(color, p.shape)])


def station(step=.02):
    return np.vstack([rectangle(*spec, step=step) for spec in BOXES] + [
        rectangle([0, 0, h], [8, 6, 0], 0, GRAY, step) for h in (0, 3)] + [
        rectangle([0, 3, 1.5], [8, 0, 3], 0, GRAY, step)])


class Survey(Project):
    def views(self, *views):
        self.write("src/generated/survey.json", views)

    def propose(self, *args):
        self.output = self.cli("propose", *args)
        self.path = self.root / "tools/out/objects/proposals.json"
        return self.read(self.path)["proposals"]


class ProposalTests(Survey):
    def test_boxes_and_shuffled_scan(self):
        self.views(CAMERA)
        samples = station()
        ply(self.scan, samples)
        proposals = self.propose()
        self.assertEqual(len(proposals), 3, self.output)
        self.assertFalse(self.file.exists())
        for e, (center, size, yaw, color) in zip(sorted(proposals, key=lambda e: e["at"]["room"][0]), BOXES):
            np.testing.assert_allclose(e["at"]["room"], center, atol=.05)
            np.testing.assert_allclose(e["size"], size, atol=.05)
            self.assertLess(abs((e["yawDeg"] - yaw + 90) % 180 - 90), 3)
            np.testing.assert_allclose(e["colors"][0]["rgb"], color, atol=.03)
            self.assertIsNone(e["shine"])
            self.assertGreater(e["confidence"]["extent"], .8)
            self.assertEqual(e["standsOn"], "floor")
        expected = self.path.read_bytes()
        np.random.default_rng(123).shuffle(samples)
        ply(self.scan, samples)
        self.propose()
        self.assertEqual(expected, self.path.read_bytes())

    def test_half_density_and_noise(self):
        self.views(CAMERA)
        rng = np.random.default_rng(42)
        samples = station()
        samples = samples[rng.choice(len(samples), len(samples)//2, replace=False)]
        samples[:, :3] += rng.normal(0, .02, (len(samples), 3))
        ply(self.scan, samples)
        groups = self.propose()
        for center, *_ in BOXES:
            self.assertTrue(any(np.linalg.norm(e["at"]["room"] - np.array(center)) < .08 for e in groups), self.output)

    def test_box_override_raised_floor_and_shine(self):
        self.views(dict(CAMERA, x=-30), dict(CAMERA, x=30))
        samples = station()
        samples[:, 2] += .25
        samples = np.column_stack([samples, np.full(len(samples), 4), np.full(len(samples), .2)])
        samples[::7, 6:] = [-8, 100]  # excluded by scene.raw, must not contribute SH
        ply(self.scan, samples, sh=True)
        self.write("src/generated/floor.json", dict(res=10, x0=-5, z0=-5, nx=1, nz=1, h=[.25]))
        self.assertEqual(self.propose(), [])
        entry, = self.propose("--box", "-2.5,-.8,-1,2")
        self.assertEqual(entry["standsOn"], "floor")
        self.assertLess(entry["heightOffFloor"], .05)
        self.assertTrue(0 < entry["shine"] < 1, entry["shine"])

    def test_stale_and_large_groups(self):
        self.inventory()
        ply(self.scan, rectangle([0, 1, 1], [7, .4, .3], 0, RED))
        self.assertIn("objects.py check", self.cli("propose", fail=True))
        self.cli("check")
        self.assertEqual(self.propose("--box=-5,5,-3,3"), [])
        self.assertIn("outline", self.output)


SIGN = dict(view=0, box=[419, 239, 541, 301])
ALSO = dict(view=1, outline=[[443, 239], [565, 239], [565, 301], [443, 301]])


class AddTests(Survey):
    def batch(self, *items, fail=False, place=0):
        self.write("names.json", items)
        return self.cli("add", "--batch", "names.json", "--place", str(place), fail=fail)

    def signs(self):
        self.views(CAMERA, dict(CAMERA, x=.2))
        ply(self.scan, np.vstack([rectangle([x, 0, 1.5], [1, 0, .5], 0, BLUE, .012) for x in (0, 1.5)]
                                 + [rectangle([0, .015, 1.5], [5, 0, 3], 0, GRAY, .018)]))

    def test_flush_sign_and_agreement(self):
        self.signs()
        out = self.batch(dict(SIGN, name="sign", kind="sign"), dict(SIGN, also=ALSO, name="same"),
                         dict(SIGN, also=dict(view=0, box=[239, 239, 361, 301]), name="other"))
        one, same, other = self.read()["objects"]
        np.testing.assert_allclose(one["size"], [1, 0, .5], atol=.05)
        self.assertEqual(one["colors"][0]["hex"], "#2642d1")
        self.assertEqual(one["confidence"]["position"], .6)
        self.assertGreater(same["confidence"]["position"], .9)
        self.assertLess(other["confidence"]["position"], .2)
        self.assertIn("position", out)
        self.assertGreaterEqual(len(one["views"]), 2)
        self.assertGreater(one["views"][0]["seen"], .9)
        self.assertLess(abs(one["seed"][1]), .01)

    def test_occlusion_and_blend(self):
        self.views(CAMERA)
        front = rectangle([0, -1, 1.5], [1.4, 0, 1.2], 0, BLUE, .01)
        behind = rectangle([0, 0, 1.5], [.8, 0, .4], 0, RED, .01)
        ply(self.scan, np.vstack([behind, front]))
        proposals = self.propose()
        hidden, = [e for e in proposals if e["colors"][0]["rgb"][0] > .7]
        self.assertLess(hidden["views"][0]["seen"], .2)
        self.script("""
depth, front, color = o.seen(0, o.survey(0)[0])
assert depth.shape == (180, 320) and abs(depth[90,160]-3) < .01
assert front[90,160] >= 0 and color[90,160,2] > .75
""")

    def test_cut_and_grow_floor(self):
        self.views(CAMERA, dict(CAMERA, h=3, z=0, pitch=-90))
        ply(self.scan, np.vstack([rectangle([0, 0, 1.5], [1, 0, .5], 0, BLUE, .012),
                                  rectangle([1.5, 0, 0], [.6, .6, 0], 0, GRAY, .012)]))
        floor = dict(view=1, box=[187, 217, 293, 323])
        self.batch(dict(SIGN, name="sign"))
        self.batch(dict(id="sign", grow=floor))
        grown, = self.read()["objects"]
        self.assertGreater(grown["size"][2], 1.5)
        self.batch(dict(id="sign", cut=floor))
        cut, = self.read()["objects"]
        np.testing.assert_allclose(cut["size"], [1, 0, .5], atol=.05)
        self.assertLess(cut["shape"]["cells"], grown["shape"]["cells"])

    def test_join_each_and_drop(self):
        self.views(CAMERA)
        ply(self.scan, station())
        self.propose()
        self.batch(dict(n=[1, 2], name="pair"), dict(n=[1, 2], each=True, name="column", words=["post"]))
        pair, a, b = self.read()["objects"]
        self.assertEqual([a["name"], b["name"]], ["column 1", "column 2"])
        self.assertEqual(pair["shape"]["cells"], a["shape"]["cells"] + b["shape"]["cells"])
        self.batch(dict(drop=b["id"]))
        self.batch(dict(n=3, name="passenger", kind="person"))
        e = self.read()["objects"][-1]
        self.assertEqual(e["number"], 4)
        self.assertIsNone(e["mayAppear"])
        self.assertTrue((self.root / e["shape"]["file"]).exists())

    def test_bad_line_writes_nothing(self):
        self.signs()
        self.assertIn("2", self.batch(dict(SIGN, name="sign"), dict(SIGN, name="bad", size=[1, 2, 3]), fail=True))
        self.assertFalse(self.file.exists())
        self.assertFalse((self.root / "src/objects").exists())
        self.batch(dict(SIGN, name="sign"))
        before = {p: p.read_bytes() for p in (self.root / "src").rglob("*.json")}
        self.batch(dict(drop="sign"), dict(SIGN, name="bad", view=9), fail=True)
        self.assertEqual(before, {p: p.read_bytes() for p in (self.root / "src").rglob("*.json")})

    def test_second_place_batch_and_stale_proposals(self):
        self.views(dict(CAMERA, place=1))
        path = self.root / "public/chambers.ply"
        ply(path, rectangle([0, 0, -.8], [.6, .3, .4], 0, BLUE))
        self.cli("propose", "--place", "Chambers Street")
        self.batch(dict(n=1, name="bench"), place=1)
        e, = self.read()["objects"]
        np.testing.assert_allclose(e["at"]["room"], [-2, 1, 1.4], atol=.001)
        self.assertEqual(e["place"], 1)
        ply(path, rectangle([0, 0, -.8], [.6, .3, .4], 0, RED))
        self.cli("check")
        self.assertIn("propose", self.batch(dict(n=1, name="old"), place=1, fail=True))


class Inventory(Project):
    """Three objects in the first place and one in the second."""
    def setUp(self):
        super().setUp()
        self.inventory()
        doc = self.read()
        bench, = doc["objects"]
        bench.update(id="west", name="west bench", words=["seat"], confirmed=None)
        bench["shape"]["file"] = "src/objects/west.json"
        doc["places"]["1"] = self.record()
        for key, k, n, u in [("east", 0, 2, 8), ("stairs", 0, 3, 7.5), ("post", 1, 1, 0)]:
            e = dict(bench, id=key, name="east bench" if key == "east" else key,
                     words=["seat"] if key == "east" else [], number=n, place=k,
                     colors=[dict(hex="#d13b24", rgb=RED, share=1)],
                     at=dict(room=[u, 0, 1], world=[u, 1, 0]), shape=dict(bench["shape"], file=f"src/objects/{key}.json"))
            doc["objects"].append(e)
        self.write(self.file, doc)
        self.script("""
doc = o.json.loads(o.FILE.read_bytes())
shape = o.json.loads((o.ROOT / "src/objects/bench.json").read_bytes())
for e in doc["objects"]:
    own = dict(shape, id=e["id"], place=e["place"])
    e["shape"]["digest"] = o.digest(own)
    o.atomic(o.ROOT / e["shape"]["file"], own)
o.atomic(o.FILE, doc)
""")

    def record(self):
        self.script("o.atomic(o.ROOT / 'record.json', o.place_record(1))")
        return self.read("record.json")


class AskTests(Inventory):
    def test_find_by_color_words_and_proximity(self):
        result = self.cli("find", "blue bench")
        self.assertIn("west", result)
        self.assertNotIn("east", result)
        self.assertIn("#2642d1", result)
        self.assertEqual(len(self.cli("find", "seat").splitlines()), 2)
        self.assertIn("east", self.cli("find", "near stairs").splitlines()[0])
        self.assertIn("no match", self.cli("find", "lantern").lower())

    def test_list_place_and_stale_guard(self):
        self.assertEqual(len(self.cli("list").splitlines()), 4)
        self.assertEqual(len(self.cli("list", "--place", "0").splitlines()), 3)
        self.assertIn("post", self.cli("list", "--place", "Chambers Street"))
        self.cfg["places"][0]["scale"] = 3
        self.write("src/scene.json", self.cfg)
        self.assertIn("objects.py check", self.cli("find", "west", fail=True))

    def test_subject_typechecks(self):
        first = self.cli("subject", "west")
        second = self.cli("subject", "post")
        self.assertIn("at(1.5, 0.4, 0.5)", first)
        self.assertIn("atPlace(1,", second)
        self.assertFalse((self.root / "src/blocking.ts").exists())
        modules = ROOT / "review/node_modules"
        tsc = modules / "typescript/bin/tsc"
        if not tsc.is_file():
            self.skipTest("review TypeScript unavailable")
        (self.root / "src/morphlab").mkdir()
        for file in ("room.ts", "places.ts", "morphlab/defaults.ts", "morphlab/modes.ts"):
            shutil.copy2(ROOT / "core/src" / file, self.root / "src" / file)
        self.cfg.update(room=dict(C=[0, 0], A=[1, 0], N=[0, 1]))
        self.write("src/scene.json", self.cfg)
        self.write("src/generated/floor.json", dict(nx=0, nz=0, res=.05, x0=0, z0=0, h=[]))
        self.write("src/generated/floors.json", [])
        self.write("tsconfig.json", dict(compilerOptions=dict(module="esnext", moduleResolution="bundler",
                   target="es2022", allowImportingTsExtensions=True, resolveJsonModule=True, skipLibCheck=True,
                   paths={"three": [(modules / "@types/three/index.d.ts").as_posix()]})))
        content = 'import {at, atPlace, type P3} from "./room.ts";\nconst SUBJ: Record<string,P3> = {\n'
        (self.root / "src/check.ts").write_bytes((content + first + second + "};\n").encode())
        result = subprocess.run(["node", tsc, "--noEmit"], cwd=self.root, env=self.env, capture_output=True,
                                text=True, timeout=20)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


class StabilityTests(Survey):
    def test_adding_group_does_not_reintroduce_floor(self):
        self.views(CAMERA)
        samples = np.vstack([rectangle(*BOXES[0]), rectangle([0, 0, 0], [6, 4, 0], 0, GRAY)])
        ply(self.scan, samples)
        group, = self.propose()
        self.write("names.json", [dict(n=1, name="bench")])
        self.cli("add", "--batch", "names.json")
        entry, = self.read()["objects"]
        self.assertEqual(entry["at"], group["at"])
        self.assertEqual(entry["colors"], group["colors"])

    def test_frame_extensions_survive_checks(self):
        self.inventory()
        doc = self.read()
        record = doc["places"]["0"]
        record["frame"]["extra"] = 42
        record["scan"]["extra"] = 7
        self.write(self.file, doc)
        self.assertIn("bench", self.cli("list"))
        self.cfg["scale"] = 2
        self.write("src/scene.json", self.cfg)
        self.assertIn("1 moved", self.cli("check"))
        record = self.read()["places"]["0"]
        self.assertEqual((record["frame"]["extra"], record["scan"]["extra"]), (42, 7))


    def test_validate_before_decoding_and_reuse_view(self):
        self.views(CAMERA)
        ply(self.scan, rectangle([0, 0, 1.5], [1, 0, .5], 0, BLUE, .012))
        self.write("bad.json", [dict(SIGN, name="sign"), dict(SIGN, name="bench", color="blue")])
        self.write("good.json", [dict(SIGN, name="sign"), dict(SIGN, name="sign")])
        self.script("""
from unittest.mock import patch
with patch.object(o.scene, "raw", side_effect=AssertionError("decoded before checking batch")):
    try:
        o.add(o.load(), 0, "bad.json")
    except ValueError as err:
        assert "line 2" in str(err)
    else:
        assert False
with patch.object(o.views, "blend", wraps=o.views.blend) as blend:
    o.add(o.load(), 0, "good.json")
    assert blend.call_count == 1, blend.call_count
""")

    def test_shape_origin_and_find_limits(self):
        self.script("""
import base64
runs = base64.b64encode(np.array([[1, 2], [7, 1]], dtype="<u4").tobytes()).decode()
shape = dict(origin=[.01, .01, .01], dims=[2, 2, 2], voxel=.04, runs=runs)
p = np.array([[.011,.011,.011], [.051,.011,.011], [.011,.051,.011], [.051,.051,.051]])
assert o.members(p, shape).tolist() == [1,2,3]
entries = [dict(id=f"seat-{i}", name="seat", words=[], colors=[dict(rgb=[0,0,1])]) for i in range(9)]
assert len(o.find(entries, "seat")) == 5
entries[-1]["id"] = "near-stairs"
assert o.find(entries, "near-stairs")[0] is entries[-1]
""")


    def test_reframe_moves_original_box_even_with_a_neighbor_in_its_cell(self):
        # A front pick does not include the back of the wall, but its saved 4 cm cells can.
        front = self.points.copy()
        front[:, 1] = .2
        wall = front.copy()
        wall[:, 1] += .015
        ply(self.scan, np.vstack([front, wall]))
        self.script("""
doc = o.load()
doc["places"]["0"] = o.place_record(0)
e = dict(id="sign", number=1, name="sign", kind="sign", place=0, words=[], state="ok",
         confidence=dict(name="once", position=.6), selection=None, note="", confirmed=None)
shape = o.measure(o.Cloud(0), np.arange(8), e)
doc["objects"].append(e)
o.save(doc, {"sign":shape})
""")
        self.cfg.update(scale=2, rot=[0, np.pi/2, 0], floor=.1)
        self.write("src/scene.json", self.cfg)
        self.cli("check")
        e, = self.read()["objects"]
        np.testing.assert_allclose(e["at"]["room"], [.4, -3, .9], atol=.001)
        np.testing.assert_allclose(e["size"], [2, 0, 1.6], atol=.001)
        self.assertAlmostEqual(e["yawDeg"], 90, delta=.001)


def hazy(parts, count=20_000):
    rng = np.random.default_rng(123)
    p = np.vstack(parts)
    haze = rng.uniform([-2, -1.5, 0], [2, 1.5, 2.5], (count, 3))
    return np.vstack([np.column_stack([p, np.full(len(p), 4)]),
                      np.column_stack([haze, np.broadcast_to(GRAY, haze.shape), np.full(count, -2.4)])])


def busy_station():
    block = rectangle([0, 0, .8], [.24, .16, .24], 0, BLUE, .035)
    parts = [block + [x*.45-4, y*.45-3, 0, 0, 0, 0] for x in range(20) for y in range(15)]
    return hazy(parts, 60_000)


class FixTests(Survey):
    def vanished(self, together):
        self.inventory()
        ply(self.scan, self.points + [10, 0, 0, 0, 0, 0])
        if not together:
            self.cli("check")
        self.cfg.update(scale=2, floor=.1)
        self.write("src/scene.json", self.cfg)
        self.cli("check")
        e, = self.read()["objects"]
        self.assertEqual(e["state"], "look")
        np.testing.assert_allclose(e["at"]["room"], [3, .8, .9], atol=.001)
        self.assertAlmostEqual(e["seed"][2], .1, places=5)
        self.assertAlmostEqual(self.read(e["shape"]["file"])["origin"][0], 1.98, delta=.041)
        self.assertIn("look", self.cli("list"))
        self.write("drop.json", [{"drop": "bench"}])
        self.cli("add", "--batch", "drop.json")
        self.assertFalse(self.read()["objects"])

    def test_vanish_then_reframe(self):
        self.vanished(False)

    def test_vanish_and_reframe(self):
        self.vanished(True)

    def test_hazy_boxes(self):
        self.views(CAMERA)
        ply(self.scan, hazy([rectangle([x, 0, .6], [1, .6, 1.2], 0, BLUE) for x in (-1, 1)]))
        boxes = self.propose()
        self.assertEqual(len(boxes), 2, self.output)
        for e in boxes:
            self.assertAlmostEqual(e["size"][1], .6, delta=.05)

    def test_kiosk_with_and_without_haze(self):
        self.views(CAMERA)
        for n in (0, 20_000):
            with self.subTest(n=n):
                ply(self.scan, hazy([rectangle([0, 0, 1.1], [2.4, 2.4, 2.2], 0, RED)], n))
                kiosk, = self.propose()
                np.testing.assert_allclose(kiosk["size"], [2.4, 2.4, 2.2], atol=.05)

    def test_flags_and_plane_report(self):
        self.views(CAMERA)
        pieces = [rectangle([x, 0, .5], [1, .6, 1], 0, BLUE) for x in (-.5, .5)]
        pieces += [rectangle([2, 0, 1.5], [.3, .3, 3], 0, RED),
                   rectangle([0, 0, 3], [6, 6, 0], 0, GRAY)]
        ply(self.scan, np.vstack(pieces))
        self.propose("--box=-1,2.5,-2,2")
        self.write("names.json", [dict(n=1, name="bench"), dict(n=2, name="post")])
        added = self.cli("add", "--batch", "names.json")
        listing = self.cli("list")
        self.assertIn("?", added)
        self.assertIn("confidence", listing.lower())
        self.assertIn("ceiling", self.output)
        self.assertIn("possibly merged", listing)
        self.assertIn("scan edge", listing)
        self.assertIn("clipped", listing)
        for e in self.read()["objects"]:
            self.assertLess(e["confidence"]["score"], .6)
            self.assertIn("seen once", e["flags"])
        post = max(self.read()["objects"], key=lambda e: e["size"][2])
        self.assertTrue(any(c["kind"] == "ceiling" and c["meters"] > .05 for c in post["cuts"]))

    def test_cp1252_and_keys(self):
        self.views(CAMERA)
        ply(self.scan, rectangle([0, 0, 1.5], [1, 0, .5], 0, BLUE, .012))
        self.write("names.json", [dict(SIGN, name=name) for name in ("\u99c5\u306e\u30d9\u30f3\u30c1", "1 A", "1 A")])
        self.cli("add", "--batch", "names.json")
        self.process("-c", """
import sys; sys.path.insert(0, "tools"); import objects as o
sys.stdout.reconfigure(encoding="cp1252", errors="strict")
sys.stderr.reconfigure(encoding="cp1252", errors="strict")
sys.argv = ["objects.py", "list"]
o.main()
sys.stdout = sys.stderr = None
o.safe_streams()
""")
        doc = self.read()
        self.assertEqual(doc["units"], "meters")
        self.assertEqual(doc["axes"]["room"], ["u", "v", "height"])
        keys = [e["key"] for e in doc["objects"]]
        self.assertEqual(len(set(keys)), 3)
        for key in keys:
            self.assertRegex(key, r"^[A-Za-z_][A-Za-z_0-9]*$")
        doc["objects"][0]["name"] = "bench"
        self.write(self.file, doc)
        self.cli("check")
        self.assertEqual(keys, [e["key"] for e in self.read()["objects"]])

    def test_reference_survives_repeated_checks(self):
        p = rectangle([0, 0, .5], [1, .6, 1], 0, BLUE, .035)
        ply(self.scan, p)
        self.inventory()
        ref, = self.read()["objects"]
        outputs, shapes = [], []
        for i in range(3):
            rounded = p.copy()
            rounded[:, :3] += np.random.default_rng(i).normal(0, .003, (len(p), 3))
            ply(self.scan, rounded)
            outputs.append(self.cli("check"))
            shapes.append(self.read()["objects"][0]["shape"]["cells"])
        self.assertEqual(shapes, [ref["shape"]["cells"]]*3)
        self.assertTrue(all("overlap" in s for s in outputs))
        ply(self.scan, p[p[:, 0] < -.4])
        self.cli("check")
        remnant, = self.read()["objects"]
        self.assertEqual(remnant["state"], "look")
        self.assertEqual(remnant["shape"], ref["shape"])
        self.assertEqual(remnant["at"], ref["at"])

    def test_benchmark_and_offsets(self):
        self.views(*(dict(CAMERA, x=x) for x in range(-2, 2)))
        ply(self.scan, busy_station())
        groups = self.propose()
        self.assertEqual(len(groups), 128)
        self.assertIn("dropped", self.output)
        self.assertIn("128 total", self.output)
        self.propose("--offset", "29")
        self.assertIn("30  ", self.output)
        self.write("names.json", [dict(n=list(range(1, 36)), each=True, name="post")])
        self.cli("add", "--batch", "names.json")
        listing = self.cli("list", "--offset", "29")
        self.assertIn("35 total", listing)
        self.assertIn("post-35", listing)
        self.assertNotIn("post-29", listing)

    def test_empty_diagnostic(self):
        self.views(CAMERA)
        for scale in (.1, 10):
            self.cfg.update(scale=scale, floor=-1.5)
            self.write("src/scene.json", self.cfg)
            self.propose()
            self.assertIn("scale", self.output)
            self.assertIn("floor", self.output)
            self.assertIn("plystats.py", self.output)


    def test_no_blend_outside_camera_and_offset_reuses_proposals(self):
        self.views(dict(CAMERA, yaw=-90))
        ply(self.scan, rectangle(*BOXES[0]))
        self.script("""
from unittest.mock import patch
with patch.object(o.views, "blend", side_effect=AssertionError("no groups in frame")):
    o.propose(0, None)
with patch.object(o.scene, "raw", side_effect=AssertionError("decoded for next page")):
    sys.argv = ["objects.py", "propose", "--offset", "1"]
    o.main()
""")


    def test_open_scan_edge_without_search_box(self):
        self.views(CAMERA)
        p = rectangle([0, 0, .5], [1, .6, 1], 0, RED)
        ply(self.scan, p[p[:, 0] < .2])
        group, = self.propose()
        self.assertIn("scan edge", group["flags"])

    def test_check_upgrades_old_inventory_and_retains_key(self):
        self.inventory()
        self.script("""
doc = o.load()
doc.pop("axes", None)
doc.pop("units", None)
e, = doc["objects"]
e.pop("key", None)
o.atomic(o.FILE, doc)
o.check(o.load(), True)
upgraded = o.json.loads(o.FILE.read_bytes())
assert upgraded["units"] == "meters"
assert upgraded["objects"][0]["key"].isascii()
assert upgraded["objects"][0]["confirmed"] == e["confirmed"]
""")


    def test_empty_diagnostic_distinguishes_camera_and_floor(self):
        self.views(dict(CAMERA, z=-50))
        self.script("""
from contextlib import redirect_stdout
import gc
import importlib.abc
import importlib.util
from io import StringIO
out = StringIO()
with redirect_stdout(out):
    o.propose(0, None)
assert "outside" in out.getvalue(), out.getvalue()
o.scene.DEFS[0]["floor"] = 4
out = StringIO()
with redirect_stdout(out):
    o.propose(0, "-3,3,-3,3")
assert "below" in out.getvalue(), out.getvalue()
""")


class RealTests(Survey):
    batch = AddTests.batch

    def test_disconnected_planes(self):
        self.views(CAMERA)
        ply(self.scan, np.vstack([rectangle([x, 1, 1.5], [4, 0, 3], 0, GRAY, .035)
                                  for x in (-8, 8)]))
        self.assertFalse(self.propose())
        self.assertEqual(sum(p["removed"] for p in self.read(self.path)["planes"]), 2*116*87)

    def test_sparse_confidence(self):
        self.script("""
for name in ('guess','once','seen'):
    e = dict(confidence=dict(name=name, position=.9, extent=.04))
    o.score(e)
    assert e['confidence']['score'] >= .6, e
    e['confidence']['position'] = .1
    o.score(e)
    assert e['confidence']['score'] < .6
""")

    def test_two_sides(self):
        self.views(CAMERA, dict(CAMERA, x=-4, z=0, yaw=0))
        ply(self.scan, rectangle([0, 0, 1.5], [1, 1, .5], 0, BLUE, .015))
        box = [410, 234, 550, 306]
        self.batch(dict(view=0, box=box, also=dict(view=1, box=box), name="cart"))
        e, = self.read()["objects"]
        self.assertGreater(e["confidence"]["position"], .6)
        self.assertGreater(min(e["size"][:2]), .95)

    def test_palette_rank_swap(self):
        self.points[:4, 3:] = RED
        ply(self.scan, self.points)
        self.inventory()
        doc = self.read()
        doc["objects"][0]["colors"].reverse()
        self.write("src/objects.json", doc)
        ply(self.scan, self.points[::-1])
        self.assertIn("1 carried", self.cli("check"))

    def test_ground_contact(self):
        self.views(CAMERA)
        ply(self.scan, np.vstack([rectangle([0, 0, 0], [6, 6, 0], 0, GRAY),
                                  rectangle([0, 0, .5], [1, .6, 1], 0, BLUE)]))
        e, = self.propose()
        self.assertEqual(e["standsOn"], "floor")
        self.assertNotIn("clipped", e["flags"])

    def test_check_pages(self):
        self.inventory()
        doc = self.read()
        doc["objects"][0].update(state="look", confirmed=None)
        self.write("src/objects.json", doc)
        self.assertIn("1 look", self.cli("check"))
        page = self.cli("check", "--offset", "1")
        self.assertIn("1 total", page)
        self.assertNotIn("bench", page)

    def test_deep_cart(self):
        self.views(CAMERA)
        ply(self.scan, rectangle([0, 0, 1.5], [1, 1.4, .6], 0, BLUE))
        self.batch(dict(view=0, box=[405, 224, 555, 316], name="cart"))
        e, = self.read()["objects"]
        self.assertGreater(e["size"][0], 1.35)
        self.assertGreater(e["shape"]["cells"], 2000)

    def test_edit_feedback(self):
        self.views(CAMERA)
        ply(self.scan, rectangle([0, 0, 1.5], [1, 0, .5], 0, BLUE))
        self.batch(dict(SIGN, name="sign"))
        grow = dict(id="sign", grow=SIGN)
        out = self.batch(grow, grow)
        self.assertIn("unchanged", out)
        self.assertEqual(out.count("sign"), 1)
        self.assertIn("cells", self.batch(dict(id="sign", cut=dict(view=0, box=[420, 240, 450, 300]))))

    def test_large_locations(self):
        self.views(CAMERA)
        ply(self.scan, rectangle([0, 0, 1], [10, .4, .3], 0, BLUE, .035))
        self.propose()
        self.assertIn("10.", self.output)
        self.assertIn("at", self.output)

    def test_height_box(self):
        ply(self.scan, np.vstack([rectangle([0, 0, h], [1, .4, .5], 0, BLUE) for h in (1, 4)]))
        e, = self.propose("--box", "-2,2,-2,2,3,5")
        self.assertAlmostEqual(e["at"]["room"][2], 4)
        self.cli("propose", "--box", "-2,2,-2,2,5,3", fail=True)

    def test_name_priority(self):
        self.inventory()
        doc = self.read()
        name = "litter drum behind the second turnstile by the platform stairs"
        doc["objects"][0].update(name=name, flags=["scan edge", "possibly merged"])
        self.write("src/objects.json", doc)
        self.assertIn(name, self.cli("list"))
        self.assertIn(name, self.cli("find", "bench"))

    def test_grow_by_number(self):
        self.views(CAMERA)
        ply(self.scan, np.vstack([rectangle([x, 0, 1], [1, .4, .5], 0, BLUE) for x in (-1, 1)]))
        self.propose()
        self.batch(dict(n=1, name="gate"))
        self.batch(dict(id="gate", grow=dict(n=[2])))
        e, = self.read()["objects"]
        self.assertEqual((e["id"], e["number"]), ("gate", 1))
        self.assertGreater(e["size"][0], 2.9)

    def test_confirm(self):
        self.inventory()
        # inventory() seeds an owner confirmation. Exercise the protected case
        # first, then start the policy matrix with an unconfirmed entry.
        self.cli("confirm", "bench", "--by", "agent", fail=True)
        doc = self.read()
        doc["objects"][0]["confirmed"] = None
        self.write("src/objects.json", doc)
        self.cli("confirm", "bench", "--by", "agent")
        self.script("""
e, = o.load()['objects']
assert e['confirmed']['by'] == 'agent'
for policy in ('drafts', 'always', 'never'):
    o.AGENT_CONFIRM = policy
    assert o.usable(e, 'draft') == (policy != 'never')
    assert o.usable(e, 'send') == (policy == 'always')
""")
        self.cli("confirm", "bench", "--by", "user", fail=True)
        self.cli("confirm", "bench", "--by", "user", "--said", "yes")
        self.assertEqual(self.read()["objects"][0]["confirmed"]["said"], "yes")
        ply(self.scan, self.points + [10, 0, 0, 0, 0, 0])
        self.cli("check")
        self.assertIn("look", self.cli("confirm", "bench", "--by", "agent", fail=True))


class AdaptiveTests(Survey):
    def test_density_settings(self):
        self.views(CAMERA)
        values = []
        for step, extent, opacity in ((.02, 11, 4), (.045, 20, 1)):
            p = rectangle([0, 0, 0], [extent, 8, 0], 0, GRAY, step)
            ply(self.scan, np.column_stack([p, np.full(len(p), opacity)]))
            self.propose()
            values.append(self.read(self.path)["settings"])
        for key in ("opacity", "minCells", "tileCount", "planeSpan", "cell", "cap"):
            self.assertNotEqual(values[0][key], values[1][key], key)

    def test_irregular_structure(self):
        self.views(CAMERA)
        floor = rectangle([0, 0, .5], [5, 4, 0], 0, GRAY, .03)
        floor[:, 2] += .08*floor[:, 1] + .16*np.floor(floor[:, 0]*1.5)
        deck = rectangle([0, 0, 4], [5, 4, 0], 0, GRAY, .03)
        deck[:, 2] -= .12*deck[:, 1]**2
        wall = rectangle([0, 4, 1.7], [5, 0, 3], 32, GRAY, .03)
        post = rectangle([0, 0, 2.25], [.1, .1, 3.5], 0, BLUE, .025)
        ply(self.scan, np.vstack([floor, deck, wall, post]))
        groups = self.propose()
        self.assertTrue(any(e["size"][2] > 3 and e["size"][0] < .2 for e in groups))
        self.assertFalse([e["size"] for e in groups if e["size"][0] > 1.])
        self.assertGreater(sum(p["removed"] for p in self.read(self.path)["planes"]),
                           .88*(len(floor) + len(deck) + len(wall)))

    def test_tall_post(self):
        self.views(CAMERA)
        ply(self.scan, rectangle([0, 0, 4], [.15, .15, 8], 0, BLUE, .03))
        post, = self.propose()
        self.assertGreater(post["size"][2], 7.9)

    def test_printed_panel(self):
        self.views(CAMERA)
        p = rectangle([0, 0, 1], [1, 0, 1], 0, BLUE, .025)
        p[p[:, 0] > 0, 3] += .24
        ply(self.scan, p)
        self.assertEqual(len(self.propose()), 1)


class RankingTests(Survey):
    def test_upright_before_deck_scrap(self):
        self.views(CAMERA)
        ply(self.scan, np.vstack([rectangle([0, 0, 4], [4, .8, .15], 0, GRAY, .03),
                                  rectangle([1, 0, 1], [.35, .35, 2], 0, RED, .03)]))
        groups = self.propose()
        self.assertGreater(groups[0]["size"][2], 1.9)

    def test_upper_landing(self):
        self.views(CAMERA)
        ply(self.scan, np.vstack([rectangle([0, 0, 3], [6, 6, 0], 0, GRAY),
                                  rectangle([0, 0, 3.5], [.4, .4, 1], 0, RED)]))
        e, = self.propose()
        self.assertNotIn("clipped", e["flags"])

    def test_confirm_then_change(self):
        self.views(CAMERA)
        ply(self.scan, rectangle([0, 0, 1.5], [1, 0, .5], 0, BLUE))
        AddTests.batch(self, dict(SIGN, name="sign"))
        self.cli("confirm", "sign", "--by", "user", "--said", "right")
        self.cli("confirm", "sign", "--by", "agent", fail=True)
        AddTests.batch(self, dict(id="sign", cut=dict(view=0, box=[420, 240, 450, 300])))
        self.assertIsNone(self.read()["objects"][0]["confirmed"])


class OutlineDepthTests(Survey):
    def test_post_on_continuous_paving(self):
        self.views(CAMERA)
        pole = rectangle([0, 0, 1.5], [.24, .24, 3], 0, RED)
        paving = rectangle([0, 2, 0], [2, 4, 0], 0, GRAY)
        ply(self.scan, np.vstack([pole, paving]))
        AddTests.batch(self, dict(view=0, box=[464, 80, 496, 460], name="pole"))
        e, = self.read()["objects"]
        self.assertLess(e["size"][0], 1)
        self.assertGreater(e["size"][2], 2.9)

    def test_disjoint_endpoints_warn(self):
        self.views(CAMERA)
        ply(self.scan, np.vstack([rectangle([x, 0, 1.5], [1, 0, .5], 0, BLUE) for x in (0, 1.5)]))
        AddTests.batch(self, dict(SIGN, name="post", also=dict(view=0, box=[239, 239, 361, 301])))
        self.assertIn("views disagree", self.cli("list"))


class LegacyTests(Survey):
    def test_old_floor_warning_and_check_order(self):
        self.script("""
doc = o.load()
doc['places']['0'] = o.place_record(0)
cloud = o.Cloud(0)
shapes = {}
for i in range(31):
    doc['places']['0'].setdefault('nextNumber', 1)
    e = o.new_entry(doc, 0, dict(name='post'), '', .9)
    e.update(flags=['clipped'], cuts=[dict(kind='floor', meters=.04)])
    shapes[e['id']] = o.measure(cloud, np.arange(len(cloud.points)), e)
doc['objects'][-1]['state'] = 'look'
o.save(doc, shapes)
o.check(doc, True)
""")
        self.assertNotIn("clipped", self.read()["objects"][0]["flags"])
        self.assertIn("post-31", self.cli("check").splitlines()[0])

    def test_long_generated_id(self):
        self.views(CAMERA)
        ply(self.scan, rectangle([0, 0, 1.5], [1, 0, .5], 0, BLUE))
        name = "turnstile next to the litter drum behind the second platform staircase"
        AddTests.batch(self, dict(SIGN, name=name))
        self.assertIn(name, self.cli("list"))


class StreetTests(Survey):
    def test_sparse_walls_across_long_capture(self):
        walls = [rectangle([u, 1, 1.5], [3.4, 0, 3], 0, GRAY, .035) for u in (-50, -25, 0, 25, 50)]
        ply(self.scan, np.vstack(walls))
        self.assertFalse(self.propose("--box=-3,3,-2,2"))
        self.assertTrue(any(p["kind"] == "wall" for p in self.read(self.path)["planes"]))


class RepairTests(Inventory):
    """One damaged entry or place must not take the rest of the inventory with it."""
    def entries(self):
        return {e["id"]: e for e in self.read()["objects"]}

    def drop(self, key, *args):
        self.write("drop.json", [dict(drop=key)])
        return self.cli("add", "--batch", "drop.json", *args)

    def test_missing_shape_and_rescan(self):
        (self.root / "src/objects/east.json").unlink()
        self.assertRegex(self.cli("list"), "east.* look .*missing or changed shape")
        ply(self.scan, np.repeat(self.points, 2, axis=0))
        self.assertRegex(self.cli("check"), "east.* look.*missing or changed shape")
        self.assertEqual({k: e["state"] for k, e in self.entries().items()},
                         dict(west="carried", east="look", stairs="look", post="ok"))  # stairs are not blue in this scan
        self.assertIn("west", self.cli("list"))
        self.assertIn("missing", self.cli("confirm", "east", "--by", "user", "--said", "yes", fail=True))
        self.drop("west")
        self.assertIn("east", self.entries())
        self.drop("east")
        self.assertEqual(set(self.entries()), {"stairs", "post"})

    def test_missing_shape_and_reframe(self):
        path = self.root / "src/objects/east.json"
        saved = path.read_bytes()
        path.unlink()
        self.cfg.update(scale=2)
        self.write("src/scene.json", self.cfg)
        self.assertIn("4 total", self.cli("check"))
        self.assertEqual(self.entries()["east"]["at"]["room"][0], 16)
        path.write_bytes(saved)  # cells in the old frame
        self.cli("check")
        self.assertEqual(self.entries()["east"]["state"], "look")

    def test_restored_shape_keeps_its_state(self):
        self.cli("confirm", "east", "--by", "user", "--said", "yes")
        path = self.root / "src/objects/east.json"
        saved = path.read_bytes()
        path.unlink()
        self.cli("check")
        self.assertEqual(self.entries()["east"]["state"], "look")
        path.write_bytes(saved)
        self.cli("check")
        east = self.entries()["east"]
        self.assertEqual((east["state"], east["confirmed"]["by"], "problem" in east), ("ok", "user", False))

    def test_removed_place(self):
        places = self.cfg.pop("places")
        self.write("src/scene.json", self.cfg)
        self.assertIn("4 total", self.cli("list"))
        self.assertRegex(self.cli("check"), "post.* look.*place 1 is not in src/scene.json")
        self.assertEqual(self.entries()["west"]["state"], "ok")
        self.assertIn("place 1", self.cli("subject", "post", fail=True))
        self.drop("west")
        self.write("src/scene.json", dict(self.cfg, places=places))
        self.cli("check")
        self.assertEqual(self.entries()["post"]["state"], "ok")
        self.write("src/scene.json", self.cfg)
        self.write("src/generated/survey.json", [CAMERA])
        self.write("grow.json", [dict(id="post", grow=SIGN)])
        self.assertIn("unknown object", self.cli("add", "--batch", "grow.json", fail=True))
        self.drop("post")
        self.assertEqual(set(self.entries()), {"east", "stairs"})
        self.assertNotIn("look", self.cli("list"))

    def test_missing_scan(self):
        (self.root / "public/chambers.ply").unlink()
        self.assertRegex(self.cli("check"), "post.* look.*scan of place 1")
        self.assertIn("west", self.cli("list"))
        self.drop("post", "--place", "1")
        self.assertNotIn("post", self.entries())

    def test_drop_while_stale(self):
        ply(self.scan, self.points[:4])
        self.drop("west")
        self.assertNotIn("west", self.entries())
        self.assertIn("objects.py check", self.cli("list", fail=True))
        self.write("mixed.json", [dict(drop="east"), dict(n=1, name="new")])
        self.assertIn("objects.py check", self.cli("add", "--batch", "mixed.json", fail=True))

    def test_save_checks_untouched_shapes(self):
        before = self.file.read_bytes()
        self.script("""
doc = o.load()
(o.ROOT / "src/objects/east.json").write_bytes(b"{}")
doc["objects"][0]["note"] = "edited"
try:
    o.save(doc, {})
except ValueError as err:
    assert "shape for east" in str(err), err
else:
    assert False, "saved over a changed shape"
""")
        self.assertEqual(before, self.file.read_bytes())

    def test_second_writer_is_refused(self):
        self.script("""
first, second = o.load(), o.load()
first["objects"][0]["note"] = "first"
second["objects"][1]["note"] = "second"
o.save(first, {})
try:
    o.save(second, {})
except ValueError as err:
    assert "again" in str(err), err
else:
    assert False, "lost an edit"
first["objects"][1]["note"] = "same process"
o.save(first, {})
notes = [e["note"] for e in o.load()["objects"]]
assert notes[:2] == ["first", "same process"], notes
""")

    def test_parallel_adds_lose_nothing(self):
        self.write("src/generated/survey.json", [CAMERA])
        ply(self.scan, rectangle([0, 0, 1.5], [1, 0, .5], 0, BLUE))
        self.cli("check")
        self.install_tools()
        jobs = []
        for name in ("one", "two"):
            self.write(f"{name}.json", [dict(SIGN, name=name)])
            jobs.append(subprocess.Popen([sys.executable, "-I", "tools/objects.py", "add", "--batch", f"{name}.json"],
                                         cwd=self.root, env=self.env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                         text=True))
        errors = {}
        for name, job in zip(("one", "two"), jobs):
            _, err = job.communicate(timeout=60)
            if job.returncode:
                errors[name] = err
        self.assertLess(len(errors), 2, errors)
        self.assertTrue(all("again" in err for err in errors.values()), errors)
        self.assertEqual({"one", "two"} - set(self.entries()), set(errors))


class LookTests(Survey):
    def changed(self):
        self.views(CAMERA)
        sign = rectangle([0, 0, 1.5], [1, 0, .5], 0, BLUE)
        ply(self.scan, sign)
        AddTests.batch(self, dict(SIGN, name="sign"))
        ply(self.scan, sign[sign[:, 0] < 0])
        self.assertIn("1 look", self.cli("check"))

    def test_measuring_again_clears_look(self):
        for edit in (dict(cut=dict(view=0, box=[510, 239, 541, 301])), dict(grow=SIGN)):
            with self.subTest(edit=edit):
                self.file.unlink(missing_ok=True)
                self.changed()
                AddTests.batch(self, dict(edit, id=self.read()["objects"][0]["id"]))
                e, = self.read()["objects"]
                self.assertEqual((e["state"], e["number"]), ("ok", 1))
                self.assertEqual(e["confidence"]["score"], .6)
                self.assertIn("0 look", self.cli("check"))

    def test_user_clears_look(self):
        self.changed()
        self.assertIn("look", self.cli("confirm", "sign", "--by", "agent", fail=True))
        self.cli("confirm", "sign", "--by", "user", "--said", "that is the sign")
        e, = self.read()["objects"]
        self.assertEqual((e["state"], e["confirmed"]["by"]), ("ok", "user"))
        self.assertIn("0 look", self.cli("check"))

    def test_repainted_object_needs_a_look(self):
        p = rectangle([0, 0, .5], [1, .6, 1], 0, BLUE, .035)
        rng = np.random.default_rng(5)
        for share, state in ((.94, "look"), (.5, "look"), (.05, "carried")):
            with self.subTest(share=share):
                ply(self.scan, p)
                self.inventory_again()
                painted = p.copy()
                painted[rng.random(len(p)) < share, 3:] = RED
                ply(self.scan, painted)
                self.cli("check")
                self.assertEqual(self.read()["objects"][0]["state"], state)

    def inventory_again(self):
        shutil.rmtree(self.root / "src/objects", ignore_errors=True)
        self.file.unlink(missing_ok=True)
        self.inventory()

    def test_rounded_positions_still_carry(self):
        # A converted scan keeps its splats and moves them slightly. The palette clusters come out in another order.
        p = rectangle([0, 0, .5], [1, .6, 1], 0, GRAY, .02)
        rng = np.random.default_rng(3)
        p[:, 3:] = np.array([BLUE, RED, GRAY, [.9, .85, .3]])[rng.integers(4, size=len(p))]
        p[:, 3:] += rng.normal(0, .08, (len(p), 3))
        p[:, 3:] = p[:, 3:].clip(0, 1)
        ply(self.scan, p)
        self.inventory()
        for seed in range(6):
            q = p.copy()
            q[:, :3] += np.random.default_rng(seed).uniform(-.002, .002, (len(p), 3))
            ply(self.scan, q)
            self.assertIn("1 carried, 0 look", self.cli("check"))


class WordingTests(Survey):
    def test_proposals_say_what_they_are(self):
        self.views(CAMERA)
        ply(self.scan, rectangle(*BOXES[0], step=.03))
        e, = self.propose()
        self.assertIn("misses most objects", self.output)
        self.assertIn("not how likely", self.output)
        self.assertNotIn("score", e["confidence"])
        AddTests.batch(self, dict(n=1, name="bench"))
        self.assertIn("not the odds", self.cli("list"))
        self.views()
        self.assertIn("misses most objects", self.cli("propose", "--box=5,6,5,6"))
        self.assertTrue("misses most objects" in (ROOT / "core/TOOLS.md").read_text(encoding="utf-8"))

    def test_names_in_scripts_with_joiners(self):
        self.script(r"""
good = ["\u0646\u06cc\u0645\u200c\u06a9\u062a", "\u0915\u094d\u200d\u0937", "\u99c5\u306e\u30d9\u30f3\u30c1", "caf\u00e9 sign"]
for name in good:
    assert o.names(dict(name=name, words=[name]))[0] == name
bad = ["", " ", "\u200c", "a\nb", "a\x1bb", "a\u202eb", "a\u200bb", "a\u2028b", "a\ud800", "x"*121, 5]
for name in bad:
    for item in (dict(name=name), dict(name="fine", words=[name])):
        try:
            o.names(item)
        except ValueError:
            continue
        assert False, ascii(item)
try:
    o.names(dict(name="fine", words=["w"]*51))
except ValueError:
    pass
else:
    assert False
""")
        self.views(CAMERA)
        ply(self.scan, rectangle([0, 0, 1.5], [1, 0, .5], 0, BLUE))
        name = "\u0646\u06cc\u0645\u200c\u06a9\u062a"
        AddTests.batch(self, dict(SIGN, name=name))
        self.assertEqual(self.read()["objects"][0]["name"], name)
        self.assertIn(name, self.cli("find", name))


class ModelTests(Survey):
    # The model CLI and its worker need the project's modules on disk.
    run_tool = Project.process

    def cli(self, *args, fail=False):
        return self.run_tool("tools/objects.py", *args, fail=fail)

    def script(self, body):
        self.run_tool("-c", "import sys; sys.path.insert(0,'tools'); import objects as o, numpy as np\n" + body)

    def setUp(self):
        super().setUp()
        self.env.update(SPLAT_ENGINES=str(self.root/"store"),
                        SPLAT_SEGMENT_WORKER=str(ROOT/"tools/tests/fake_segment_worker.py"))
        shutil.copytree(ROOT/"core/tools/segment", self.root/"tools/segment")
        for name in ("objects_model.py", "objects_lift.py", "scanin.py"):
            shutil.copy2(ROOT/"core/tools"/name, self.root/"tools")
        self.views(dict(x=0, z=0, h=1, yaw=0, pitch=0, hfov=84))
        self.model = self.root/"tools/out/objects/model.json"
        ply(self.scan, np.vstack([rectangle([2, v, 1], [0, .3, .3], 0, BLUE) for v in (-.5, .5)]))

    def run_model(self):
        return self.run_tool("tools/objects_model.py", "run", "--words", "chair, green sign")

    def test_offline_default(self):
        for name in ("Survey.tsx", "Composition.tsx"):
            shutil.copyfile(ROOT/"adapters/remotion/src"/name, self.root/"src"/name)
        self.script("""
import objects_model as m
from unittest.mock import patch
assert m.drawing(o.ROOT, 'auto') == 'renderer'
with patch.object(m, 'render', side_effect=AssertionError('unexpected render')):
    m.main(['run'])
assert o.json.loads((o.ROOT/'tools/out/objects/model/job.json').read_bytes())['draw'] == 'cpu'
""")
        self.assertIn("network", self.run_tool("tools/objects_model.py", "run", "--help"))
        self.assertIn("renderer", self.run_tool("tools/objects_model.py", "run", "--help"))

    def test_cards_follow_saved_cells(self):
        self.run_model()
        self.script("""
import objects_model as m
from PIL import Image
folder = o.ROOT/'tools/out/objects/model'
data = o.json.loads(folder.with_suffix('.json').read_bytes())
c, other = data['candidates']
cameras = m.room_views(o.json.loads((folder/'views.json').read_bytes()), data['frame'])
def tile():
    m.cards(folder, [c], o, cameras)
    with Image.open(folder/'card-1.jpg') as picture:
        return np.array(picture)[:190,:500]
original = tile()
c['masks'] = other['masks']
assert np.array_equal(original, tile())
picture = np.full((810,1440,3), 30, 'u1')
picture[:,:720,2] = 220
Image.fromarray(picture).save(folder/'view-00.png')
left = tile()
c['shape'] = other['shape']
right = tile()
assert left[:,:,2].mean() > right[:,:,2].mean() + 15
assert ((left[:,:,0] > 130) & (left[:,:,1] > 100)).sum() > 100
""")

    def test_shared_card_depth(self):
        self.run_model()
        self.script("""
import objects_model as m
from unittest.mock import patch
folder = o.ROOT/'tools/out/objects/model'
candidates = o.json.loads(folder.with_suffix('.json').read_bytes())['candidates']
cameras = o.json.loads((folder/'job.json').read_bytes())['views']
with patch.object(m,'depth',wraps=m.depth) as read:
    m.cards(folder, candidates, o, cameras)
    assert read.call_count == 1, read.call_count
""")

    def test_model_view_confidence(self):
        self.run_model()
        self.script("""
path = o.ROOT/'tools/out/objects/model.json'
data = o.json.loads(path.read_bytes())
c = data['candidates'][0]
mask, = c['masks']
c['masks'] += [dict(mask, view=i, camera=dict(mask['camera'], x=i/100)) for i in range(1,10)]
c['views'] = 10
o.atomic(path, data)
o.atomic(path.with_suffix('.stamp'), dict(scan=o.place_record(0)['scan'], digest=o.digest(data)))
""")
        text = self.batch(dict(m=1, name="panel"))
        entry, = self.read()["objects"]
        self.assertEqual(entry["model"]["views"], 10)
        self.assertGreater(entry["confidence"]["score"], .6)
        for output in (text, self.cli("list")):
            self.assertIn("10 views", output)
            self.assertIn(f"{entry['confidence']['score']:.2f}", output)
            self.assertNotIn("seen once", output)
        self.batch(dict(id="panel", replace=dict(m=2)))
        self.assertIn("seen once", self.cli("list"))
        self.batch(dict(id="panel", grow=dict(m=1)))
        self.assertNotIn("seen once", self.cli("list"))

    def test_run_sweeps_abandoned_work_only(self):
        folder = self.model.with_suffix("")
        old = folder/"tmp12345678"
        old.mkdir(parents=True)
        self.write(old/"job.json", dict(mode="run", weights=str(self.root/"store/segment-1/weights"),
                                        views=[{}], draw="cpu", low=False, prompts=[], place=0))
        self.write(old/"views.json", [{}])
        fresh = folder/"run.part-a_b12345"
        fresh.mkdir()
        unrelated = folder/"tmpabcdefgh"
        unrelated.mkdir()
        (unrelated/"note").touch()
        (folder/"run.part-almost").mkdir()
        self.run_model()
        self.assertFalse(old.exists() or fresh.exists())
        self.assertTrue((unrelated/"note").exists() and (folder/"run.part-almost").is_dir())

    def batch(self, *items, fail=False):
        self.write("batch.json", items)
        return self.cli("add", "--batch", "batch.json", fail=fail)

    def test_unmodified_without_model(self):
        # Output and bytes from the reviewed inventory on main, without the model hooks.
        import hashlib
        self.views(CAMERA)
        ply(self.scan, rectangle([0, 0, 1], [.4, .2, .5], 0, BLUE))
        self.propose()
        self.assertEqual(self.output, "1  0.40x0.20x0.50m 0.00,0.00,1.00 #2642d1\n"
                         "Suggestions only. This misses most objects (found 14 of 52 in trials): mark the rest.\n"
                         "? marks a shape warning, not how likely a group is to be an object.\n"
                         "dropped 0 faint splats, 0 tiny groups, 0 over cap\n1 total\n")
        self.assertEqual(self.batch(dict(n=1, name="bench")), "1 bench  score 0.60 seen once\n"
                         "Confidence is position, coverage and warnings, not the odds it is an object. ? review.\n")
        files = self.path, self.file, self.root/"src/objects/bench.json"
        self.assertEqual([hashlib.sha256(p.read_bytes()).hexdigest() for p in files],
                         ["a4d91cd07d6c63efc5148b5ac8c4afb260c6aab1576e2034f253d978e85bfd37",
                          "e409445ae324d1c4ee37db24a0dec85859a03002051599e186866bf995b5f01a",
                          "e1bad818b8c524dea9b1a20ad07da825d8e78bae923424f984b235b435670708"])

    def test_private_run_cards_and_labels(self):
        from PIL import Image
        for name in ["survey-review.json", "survey_views.json"]:
            self.write("tools/out/"+name, [])
        files = [self.scan, self.root/"src/generated/survey.json", self.root/"tools/out/survey-review.json",
                 self.root/"tools/out/survey_views.json"]
        before = [f.read_bytes() for f in files]
        output = self.run_model()
        self.assertEqual(before, [f.read_bytes() for f in files])
        self.assertFalse(self.file.exists())
        self.assertIn('m1 "sign"', output)
        self.assertNotIn("../x", output)
        candidates = self.read(self.model)["candidates"]
        self.assertEqual([c["suggested"] for c in candidates], ["sign", "person"])
        self.assertEqual(candidates[1]["kind"], "person")
        sheets = list((self.model.parent/"model").glob("card-*.jpg"))
        self.assertEqual(len(sheets), 2)
        for sheet in sheets:
            with Image.open(sheet) as image:
                self.assertEqual(image.size, (1500, 1200))
        self.assertIn("word", self.run_tool("tools/objects_model.py", "run", "--words", "../x", fail=True))

    def test_accept_join_and_moved_scale(self):
        self.run_model()
        self.assertIn("name", self.batch(dict(m=1), fail=True))
        self.batch(dict(m=[1, 2], name="pair", words=["panel"]))
        entry, = self.read()["objects"]
        self.assertEqual(entry["from"], "agent+model+scan")
        self.assertGreater(entry["size"][0], 1)
        self.assertEqual(entry["confidence"]["position"], .6)
        path = self.root/entry["model"]["masks"]["file"]
        masks = self.read(path)
        self.assertEqual(len(masks["masks"]), 2)
        self.cfg["scale"] = 2
        self.write("src/scene.json", self.cfg)
        self.assertIn("1 moved", self.cli("check"))
        self.assertEqual(self.read(path), masks)
        self.assertAlmostEqual(self.read()["objects"][0]["at"]["room"][0], 4)
        path.unlink()
        self.cli("check")

    def test_grow_replace_confirm_stale(self):
        self.run_model()
        self.batch(dict(m=1, name="gate"))
        first, = self.read()["objects"]
        self.assertIn("listed as gate", self.run_model())
        for action in ("grow", "replace"):
            self.cli("confirm", "gate", "--by", "user", "--said", "yes")
            change = {"id":"gate", action:{"m":2}}
            self.assertIn("said", self.batch(change, fail=True))
            self.batch(dict(change, said="please change it"))
            e, = self.read()["objects"]
            self.assertEqual((e["key"], e["number"]), (first["key"], first["number"]))
            self.assertIsNone(e["confirmed"])
            self.assertEqual(e["size"][0] > 1, action == "grow")
        self.cfg["scale"] = 2
        self.write("src/scene.json", self.cfg)
        self.cli("check")
        self.assertIn("objects_model.py run", self.batch(dict(m=1, name="gate"), fail=True))

    def test_failed_model_write(self):
        self.run_model()
        self.batch(dict(m=1, name="gate"))
        files = self.file, self.root/"src/objects/gate.json", self.root/"src/objects/gate.masks.json"
        before = [f.read_bytes() for f in files]
        self.write("batch.json", [dict(id="gate", replace=dict(m=2))])
        self.script("""
from unittest.mock import patch
original = o.atomic
def fail(path, data):
    if path == o.FILE:
        raise OSError('full')
    original(path,data)
with patch.object(o,'atomic',fail):
    try:
        o.add(o.load(),0,'batch.json')
    except OSError:
        pass
    else:
        assert False
""")
        self.assertEqual(before, [f.read_bytes() for f in files])

    def test_overlap_rows(self):
        self.script("""
import objects_model as m
def shape(start, end):
    p = np.array([[i*.04, 0, 1] for i in range(start,end)])
    return o.make_shape(p,dict(id='test',place=0))
c = dict(shape=shape(0,10),m=1,masks=[])
listed = [('gate',shape(0,9)),('pole',shape(8,20))]
groups = [dict(n=i+1,shape=shape(*bounds),standsOn='floor',flags=[])
          for i,bounds in enumerate([(0,4),(9,20),(30,40)])]
rest = m.overlaps(o,[c],listed,groups)
assert c['listed']==['gate'] and c['overlaps']==['pole']
assert c['covered']==[1] and c['partial']==[2]
assert [g['n'] for g in rest]==[2,3] and rest[0]['partial']==[1] and not rest[1]['partial']
""")
