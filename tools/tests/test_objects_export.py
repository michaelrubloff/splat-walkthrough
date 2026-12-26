"""The object export: who goes in, what is left out, safe files, and three formats that say the same.

The inventories are written by hand, because the export never decodes a scan. Every export in here also proves that
src/ and public/ keep their bytes and times.
"""
import csv
import io
import itertools
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import unittest
from unittest.mock import patch

import test_objects as base  # Its Project class by module name, so its own tests do not run twice.
import usda_strict as usda


COLUMNS = ("number key id name kind place room_u_m room_v_m room_height_m world_x_m world_y_m world_z_m length_m "
           "width_m height_m turn_deg color colors confidence flags status note scale_from basis").split()
TEXT = "key id name kind place color colors flags status note scale_from basis".split()
BASIS = ("Boxes, not exact shapes. Sizes are as good as the scan's scale. Not a survey. Colors are as scanned, "
         "with the light of that day.")
# Both places turned and scaled, the second one upside down as well.
TURNED = dict(name="Queensboro Plaza", ply="public/scene.ply", scale=1.5, floor=.1, rot=[.1, .2, .3],
              scaleFrom="a door",
              room=dict(C=[9.4, 1.33], A=[.6, -.8], N=[.8, .6]),
              places=[dict(name="Chambers Street", ply="public/chambers.ply", scale=2, floor=.2, flipX=True,
                           rot=[-.02, .1, -.01], room=dict(C=[1, 2], A=[0, 1], N=[-1, 0]))])


def entry(number=1, name="bench", place=0, by="user", **changes):
    """One inventory entry. `by` is who confirmed it, or None."""
    key = changes.pop("id", f"object-{place}-{number}")
    e = dict(id=key, number=number, name=name, kind="thing", place=place, words=[], state="ok", selection=None, note="",
             at=dict(room=[1.23456, -2.4, .75], world=[0, 0, 0]), size=[3.2, .8, 1.5], yawDeg=30.,
             seed=[0, 0, 0], colors=[dict(rgb=[.5, .25, .75], hex="#8040bf", share=1.)], flags=[],
             confidence=dict(name="seen", position=.9, extent=.5, score=.1), views=[],
             shape=dict(file=f"src/objects/{key}.json", cells=1, digest="0" * 64))
    e.update(changes)
    return dict(e, _by=by)


class Export(base.Project):
    def setUp(self):
        super().setUp()
        # Give each project its own optional tool, including when a test removes it.
        shutil.copy2(base.ROOT / "core/tools/objects_export.py", self.root / "tools")
        self.enterContext(patch.object(base, "MODULES", (*base.MODULES, "objects_export")))
        self.cfg.pop("places")  # Most films have one place.
        self.write("src/scene.json", self.cfg)

    def make(self, *entries, cfg=None):
        """Write an inventory whose place records fit the scans as they are now."""
        if cfg:
            self.cfg = cfg
            self.write("src/scene.json", cfg)
        self.write("draft.json", entries)
        self.script("""
import json
objects = json.loads(open("draft.json", "rb").read())
for e in objects:
    by = e.pop("_by")
    shape = o.make_shape(np.array([e["at"]["room"]]), e)
    o.atomic(o.ROOT / e["shape"]["file"], shape)
    e["confirmed"] = by and dict(by=by, at="2026-12-24", digest=o.confirmation_digest(e))
    if by == "user":
        e["confirmed"]["said"] = "yes"
places = {str(k): o.place_record(k) for k in range(len(o.scene.DEFS))}
o.FILE.write_bytes(json.dumps(dict(format=o.FORMAT, version=1, places=places, objects=objects)).encode())
""")

    def edit(self, change):
        doc = self.read()
        change(doc)
        self.write("src/objects.json", doc)

    def sources(self):
        return {p: (p.stat().st_mtime_ns, p.read_bytes()) for folder in ("src", "public")
                for p in (self.root / folder).rglob("*") if p.is_file()}

    def export(self, *args, fail=False):
        before = self.sources()
        text = self.cli("export", *args, fail=fail)
        self.assertEqual(self.sources(), before)
        if not fail:
            self.assertLessEqual(len(text.splitlines()), 8, text)
        return text

    @property
    def folder(self):
        return self.root / "out/objects"

    def files(self):
        return sorted(p.name for p in self.folder.iterdir()) if self.folder.exists() else []

    def name(self, tail):
        return f"{self.root.name}_objects_{tail}"

    def bytes(self, tail="v1.csv"):
        return (self.folder / self.name(tail)).read_bytes()

    def csv(self, tail="v1.csv"):
        return list(csv.DictReader(io.StringIO(self.bytes(tail).decode("utf-8-sig"), newline="")))

    def json(self, tail="v1.json"):
        return json.loads(self.bytes(tail))

    def stage(self, tail="v1.usda"):
        return usda.parse(self.bytes(tail))


class Choosing(Export):
    def test_only_what_the_user_confirmed(self):
        self.make(entry(1), entry(2, by="agent"), entry(3, by=None), entry(4, state="look"), entry(5), entry(6))
        self.edit(lambda doc: doc["objects"][4].update(size=[4, 1, 1]))  # changed after the yes
        text = self.export()
        self.assertEqual([e["number"] for e in self.json()["objects"]], [1, 6])
        self.assertFalse(self.json()["draft"])
        self.assertIn("2 written", text)
        self.assertIn("1 need", text)
        self.export("--all")
        self.assertEqual([e["status"] for e in self.json("draft_v1.json")["objects"]], [
            "confirmed by user", "confirmed by agent", "not confirmed", "needs another look", "not confirmed",
            "confirmed by user"])
        self.assertTrue(self.json("draft_v1.json")["draft"])
        self.assertIn("raft", self.stage("draft_v1.usda").layer["doc"])

    def test_people_need_an_exact_yes(self):
        people = [entry(1, kind="person")] + [entry(n, kind="person", mayAppear=v)
                                              for n, v in ((2, None), (3, False), (4, "true"), (5, 1), (6, True))]
        self.make(*people, entry(7))
        for args, tail in (((), "v1.json"), (("--all",), "draft_v1.json")):
            self.assertIn("5 people left out", self.export(*args))
            self.assertEqual([e["number"] for e in self.json(tail)["objects"]], [6, 7])

    def test_nothing_to_export(self):
        self.assertIn("no objects", self.export(fail=True))
        self.make()
        self.assertIn("no objects", self.export("--all", fail=True))
        self.make(entry(1, by="agent"))
        error = self.export(fail=True)
        self.assertEqual(len(error.splitlines()), 1)
        self.assertIn("confirm", error)
        self.assertIn("--all", error)
        self.make(entry(1, kind="person"))
        self.assertIn("mayAppear", self.export("--all", fail=True))
        self.assertFalse(self.folder.exists())

    def test_a_stale_inventory_is_refused(self):
        self.make(entry())
        self.write("src/scene.json", dict(self.cfg, scale=2))
        self.assertIn("stale inventory", self.export(fail=True))
        self.assertFalse(self.folder.exists())

    def test_todays_key_and_score(self):
        self.make(entry(id="food-cart"))
        self.export()
        row, = self.json()["objects"]
        self.assertEqual(row["key"], "p0_1_food_cart")
        self.assertEqual(row["confidence"], .8)  # .75*.9 + .25*.5, not the stored .1
        self.assertNotIn("key", self.read()["objects"][0])

    def test_unusable_keys_name_the_object(self):
        for bad in ('x" { }', "1st", "caf\u00e9", "a\n", "", None, 3):
            self.make(entry(1, key=bad, id="signal"))
            self.assertIn("signal", self.export(fail=True))
        self.make(entry(1, key="same"), entry(2, key="same", id="second"))
        self.assertIn("second", self.export(fail=True))
        self.assertFalse(self.folder.exists())

    def test_nothing_private_leaks(self):
        self.make(entry(words=["PRIVATE"], selection=dict(a="PRIVATE"), note="by the door",
                        referenceColor="PRIVATE"))

        def plant(doc):
            doc["PRIVATE"] = doc["places"]["0"]["PRIVATE"] = "PRIVATE"
            e, = doc["objects"]
            e["PRIVATE"] = e["shape"]["PRIVATE"] = e["colors"][0]["PRIVATE"] = "PRIVATE"
            e["colors"][0]["hex"] = "PRIVATE"
            e["confirmed"].update(said="PRIVATE", at="PRIVATE")
        self.edit(plant)
        self.export()
        self.assertEqual(len(self.files()), 3)
        for name in self.files():
            text = (self.folder / name).read_text(encoding="utf-8")
            self.assertIn("by the door", text)
            for secret in ("PRIVATE", self.root.name, "scene.ply", "0" * 64):
                self.assertNotIn(secret, text)
            self.assertIsNone(re.search("[0-9a-f]{64}", text))

    def test_one_place(self):
        self.make(entry(1), entry(1, place=1), cfg=TURNED)
        self.export("--place", "Chambers Street")
        self.assertEqual(self.files(), [self.name(f"p1_v1.{f}") for f in ("csv", "json", "usda")])
        self.assertEqual(list(self.json("p1_v1.json")["places"]), ["1"])

    def test_a_place_without_a_name(self):
        self.cfg.pop("name")
        self.make(entry(), cfg=self.cfg)
        self.assertIn("place 0 has no name in src/scene.json", self.export())
        self.assertEqual(self.csv()[0]["place"], "place 0")
        for name in self.files():
            self.assertNotIn("first", (self.folder / name).read_text(encoding="utf-8"))

    def test_after_the_real_survey_and_confirm_commands(self):
        self.inventory()
        self.edit(lambda doc: doc["objects"][0].update(confirmed=None))
        self.export(fail=True)
        self.cli("confirm", "bench", "--by", "user", "--said", "yes, the bench")
        self.export()
        self.assertEqual(self.csv()[0]["id"], "bench")

    def test_other_commands_do_not_load_the_export(self):
        self.make(entry())
        (self.root / "tools/objects_export.py").unlink()
        self.assertIn("1 total", self.cli("list"))
        self.assertFalse((self.root / "out").exists())


AWKWARD = ['a "sign"', "one, two; three", "two\r\nlines\u2028here", "ends in \\", "=1+1", "-5 door", "@x", "+x", "\uff1dx",
           "caf\u00e9", "\u5730\u9435", "\U0001f687 stop", "lone \ud800 half", "turned \u202e over", "   ", "\x00"]
CLEAN = ['a "sign"', "one, two; three", "two lines here", "ends in \\", "=1+1", "-5 door", "@x", "+x", "\uff1dx",
         "caf\u00e9", "\u5730\u9435", "\U0001f687 stop", "lone half", "turned over", "unnamed", "unnamed"]


class Tables(Export):
    def test_csv_and_json_values(self):
        self.make(entry(2, at=dict(room=[-.0001, -2.4, .75], world=[0, 0, 0]), yawDeg=179.999,
                        flags=["clipped", "seen once"],
                        colors=[dict(rgb=[.5, .25, .75], hex="", share=.7149), dict(rgb=[1, 0, 0], hex="", share=.2851)]),
                  entry(1, place=1), entry(1), cfg=TURNED)
        self.export()
        raw = self.bytes()
        self.assertTrue(raw.startswith(b"\xef\xbb\xbf"))
        self.assertEqual(raw.count(b"\n"), raw.count(b"\r\n"))
        self.assertEqual(raw.count(b"\r\n"), 4)
        rows, doc = self.csv(), self.json()
        self.assertEqual(list(rows[0]), COLUMNS)
        self.assertFalse(self.bytes("v1.json").startswith(b"\xef\xbb\xbf"))
        self.assertNotIn(b"\r", self.bytes("v1.json"))
        self.assertEqual((doc["format"], doc["version"], doc["basis"]), ("splat-walkthrough-object-export", 1, BASIS))
        self.assertEqual([(e["place"], e["number"]) for e in doc["objects"]], [(0, 1), (0, 2), (1, 1)])
        for row, e in zip(rows, doc["objects"]):
            for column in set(COLUMNS) - set(TEXT):
                self.assertTrue(math.isfinite(float(row[column])), column)
                self.assertNotEqual(row[column], "-0.0")
            got = [float(row[c]) for c in COLUMNS if c.endswith("_m") or c == "turn_deg"]
            self.assertEqual(got, [*e["room"], *e["world"], *e["size"], e["turnDeg"]])
            self.assertEqual((row["key"], int(row["number"]), row["name"], row["status"], row["basis"]),
                             (e["key"], e["number"], e["name"], e["status"], BASIS))
            self.assertEqual(row["place"], doc["places"][str(e["place"])]["name"])
        self.assertEqual(rows[1]["colors"], "#8040bf 71%; #ff0000 29%")
        self.assertEqual((rows[1]["color"], rows[1]["flags"]), ("#8040bf", "clipped; seen once"))
        self.assertEqual((rows[1]["turn_deg"], rows[1]["room_u_m"], rows[1]["room_v_m"]), ("0.0", "0.0", "-2.4"))
        self.assertEqual([r["scale_from"] for r in rows], ["a door", "a door", ""])

    def test_awkward_text(self):
        self.make(*[entry(n, name=text, note=text) for n, text in enumerate(AWKWARD, 1)])
        self.export()
        self.assertEqual([e["name"] for e in self.json()["objects"]], CLEAN)
        cells = [("'" if c[0] in "=+-@\uff1d" else "") + c for c in CLEAN]
        self.assertEqual([r["name"] for r in self.csv()], cells)
        self.assertEqual([r["note"] for r in self.csv()], cells[:-2] + ["", ""])
        self.assertEqual({r["room_v_m"] for r in self.csv()}, {"-2.4"})
        self.assertEqual([p.attrs["splat:name"] for p in self.stage().prims("Cube")], CLEAN)

    def test_the_matrices(self):
        self.make(entry(1), entry(2, place=1, by=None), entry(3, place=1), cfg=TURNED)
        self.export("--format", "json")
        doc = self.json()
        for e in doc["objects"]:
            u, v, h = e["room"]
            m = doc["places"][str(e["place"])]["worldFromRoom"]
            for row, want in zip(m, e["world"]):
                self.assertLess(abs(sum(a * b for a, b in zip(row, (u, h, v, 1))) - want), .002)
        self.script(f"""
import json
doc = json.loads(open("out/objects/{self.name('v1.json')}", "rb").read())
for k in (0, 1):
    m = np.array(doc["places"][str(k)]["worldFromScan"])
    raw = o.scene.raw(k)
    scan = np.column_stack([*[np.asarray(raw[c], float) for c in "xyz"], np.ones(len(raw))])
    seen = o.scene.world(place=k)
    assert m.shape == (4, 4) and len(raw)
    np.testing.assert_allclose((scan @ m.T)[:, :3], np.column_stack([seen["x"], seen["h"], seen["z"]]), atol=1e-6)
""")

    def test_the_inventory_command_refuses_an_export(self):
        self.make(entry())
        self.export()
        self.file.write_bytes(self.bytes("v1.json"))
        self.assertIn("expected splat-walkthrough-objects", self.cli("list", fail=True))


class Files(Export):
    def test_versions(self):
        self.make(entry())
        self.assertNotIn("unchanged", self.export("--format", "csv"))
        self.assertEqual(self.files(), [self.name("v1.csv")])
        self.export()  # A fuller set gets its own number.
        self.assertEqual(self.files(), [self.name(n) for n in ("v1.csv", "v2.csv", "v2.json", "v2.usda")])
        before = {p: (p.stat().st_mtime_ns, p.read_bytes()) for p in self.folder.iterdir()}
        self.assertIn("unchanged", self.export())
        self.assertIn("unchanged", self.export("--format", "json"))
        self.assertEqual({p: (p.stat().st_mtime_ns, p.read_bytes()) for p in self.folder.iterdir()}, before)
        # A client's edit stays, and the next export goes beside it.
        edited = self.folder / self.name("v2.csv")
        edited.write_bytes(b"their notes")
        self.export()
        self.assertEqual(edited.read_bytes(), b"their notes")
        self.assertEqual(len(self.files()), 7)
        self.edit(lambda doc: doc["objects"][0].update(note="moved"))
        self.export("--format", "csv")
        self.assertIn(self.name("v4.csv"), self.files())

    def test_a_withdrawn_place_leaves_the_latest_usd_set(self):
        self.make(entry(), entry(place=1), cfg=TURNED)
        self.export("--format", "usda")
        self.assertIn("unchanged", self.export("--format", "usda"))
        self.edit(lambda doc: doc["objects"][1].update(confirmed=None))
        self.assertIn("1 written", self.export("--format", "usda"))
        self.assertEqual(self.files(), [self.name(n) for n in ("v1_p0.usda", "v1_p1.usda", "v2_p0.usda")])
        self.assertEqual(self.bytes("v1_p0.usda"), self.bytes("v2_p0.usda"))
        self.assertIn("unchanged", self.export("--format", "usda"))

    def test_free_text_that_goes_out_is_announced(self):
        one = {k: v for k, v in TURNED.items() if k != "places"}
        silent = {k: v for k, v in one.items() if k != "scaleFrom"}
        for cfg, note, line in ((one, "", "The scale source goes out"), (one, "n", "1 note and the scale source go out"),
                                (silent, "n", "1 note goes out"), (silent, "", None)):
            with self.subTest(line):
                self.make(entry(note=note), cfg=cfg)
                text = self.export()
                self.assertIn(line, text) if line else self.assertNotIn("Read before sending", text)
        self.make(entry(note="a"), entry(2, note="b"), cfg=silent)
        self.assertIn("2 notes go out", self.export())

    def test_a_failed_write_leaves_no_half_version(self):
        self.make(entry())
        self.export()
        self.edit(lambda doc: doc["objects"][0].update(note="new"))
        before = {p: p.read_bytes() for p in self.folder.iterdir()}
        self.script("""
import builtins, io, os
from unittest.mock import patch
import objects_export
opened, sys.argv = [], ["objects.py", "export"]
class Full(io.FileIO):
    def write(self, data):
        super().write(data[:5])
        raise OSError("disk full")
def refuse(path, mode="r", *args, **kw):
    if mode == "xb":
        opened.append(path)
        if len(opened) == 2:
            return Full(path, mode)
    return real(path, mode, *args, **kw)
real = builtins.open
with patch("builtins.open", refuse):
    try:
        o.main()
    except OSError as exc:
        assert "disk full" in str(exc)
    else:
        assert False
assert len(opened) == 2
""")
        self.assertEqual({p: p.read_bytes() for p in self.folder.iterdir()}, before)

    def test_a_file_that_appears_first_is_kept(self):
        self.make(entry())
        self.script(f"""
from unittest.mock import patch
import objects_export
sys.argv = ["objects.py", "export"]
o.ROOT.joinpath("out/objects").mkdir(parents=True)
theirs = o.ROOT / "out/objects/{self.name('v1.json')}"
theirs.write_bytes(b"theirs")
with patch.object(objects_export, "latest", return_value=0):
    try:
        o.main()
    except FileExistsError:
        pass
    else:
        assert False
assert theirs.read_bytes() == b"theirs"
""")
        self.assertEqual(self.files(), [self.name("v1.json")])

    def link(self, path, target):
        target.mkdir()
        try:
            os.symlink(target, path, target_is_directory=True)
        except OSError:
            if os.name != "nt" or subprocess.run(["cmd", "/c", "mklink", "/J", str(path), str(target)],
                                                 capture_output=True, timeout=15).returncode:
                self.skipTest("links cannot be made here")

    def test_a_file_put_in_place_of_ours_is_kept(self):
        """Another program replaces the first file, then the second write fails. The clean-up must leave its file."""
        self.make(entry())
        self.script("""
import builtins, os
from unittest.mock import patch
import objects_export
sys.argv = ["objects.py", "export"]
opened, theirs, real = [], o.ROOT / "theirs", builtins.open
theirs.write_bytes(b"theirs")
def swap(path, mode="r", *args, **kw):
    if mode == "xb":
        opened.append(path)
        if len(opened) == 2:
            os.replace(theirs, opened[0])
            raise OSError("disk full")
    return real(path, mode, *args, **kw)
with patch("builtins.open", swap):
    try:
        o.main()
    except OSError as exc:
        assert "disk full" in str(exc)
    else:
        assert False
assert len(opened) == 2
""")
        self.assertEqual(self.files(), [self.name("v1.csv")])
        self.assertEqual(self.bytes(), b"theirs")

    def test_a_link_that_appears_after_the_first_check_is_refused(self):
        self.make(entry())
        target = self.root / "elsewhere"
        self.link(self.root / "waiting", target)
        self.script("""
import os
from unittest.mock import patch
import objects_export
sys.argv = ["objects.py", "export"]
def appear(*args):
    (o.ROOT / "out").mkdir()
    os.rename(o.ROOT / "waiting", o.ROOT / "out/objects")
    return 0
with patch.object(objects_export, "latest", appear):
    try:
        o.main()
    except (SystemExit, ValueError) as exc:
        assert "leads to another folder" in str(exc), exc
    else:
        assert False
""")
        self.assertEqual(list(target.iterdir()), [])
        (os.rmdir if os.name == "nt" else os.unlink)(self.root / "out/objects")

    def test_a_linked_output_folder_is_refused(self):
        self.make(entry())
        for place in ("out", "out/objects"):
            with self.subTest(place):
                shutil.rmtree(self.root / "out", ignore_errors=True)
                path, target = self.root / place, self.root / f"elsewhere-{len(place)}"
                path.parent.mkdir(exist_ok=True)
                self.link(path, target)
                self.assertIn("out/objects", self.export(fail=True))
                self.assertEqual(list(target.iterdir()), [])
                (os.rmdir if os.name == "nt" else os.unlink)(path)


class Scenes(Export):
    TURNS = (0, 30, 90, 137, 179.999)

    def many(self):
        self.make(*[entry(n, place=k, at=dict(room=[n * 1.7 - 4, 2.2 * n, .3 * n], world=[0, 0, 0]),
                          size=[3.2, .8, 1.5], yawDeg=turn)
                    for k in (0, 1) for n, turn in enumerate(self.TURNS, 1)], cfg=TURNED)

    def expected(self, number, k):
        """The box corners from the inventory and scene.json alone. Nothing here comes from the exporter."""
        room = (TURNED if k == 0 else TURNED["places"][0])["room"]
        u, v, h = number * 1.7 - 4, 2.2 * number, .3 * number
        t = math.radians(self.TURNS[number - 1])
        out = []
        for i, j, up in itertools.product((-1, 1), repeat=3):
            a, b = i * 1.6, j * .4
            pu, pv = u + a * math.cos(t) - b * math.sin(t), v + a * math.sin(t) + b * math.cos(t)
            out.append((room["C"][0] + pu * room["A"][0] + pv * room["N"][0], h + up * .75,
                        room["C"][1] + pu * room["A"][1] + pv * room["N"][1]))
        return out

    def worst(self, stage, k):
        far = 0
        for prim in stage.prims("Cube"):
            seen, want = usda.corners(prim), self.expected(prim.attrs["splat:number"], k)
            far = max([far] + [min(math.dist(a, b) for b in seen) for a in want]
                      + [min(math.dist(a, b) for b in want) for a in seen])
        return far

    def test_corners_and_that_the_check_can_fail(self):
        self.many()
        self.export("--format", "usda")
        self.assertEqual(self.files(), [self.name("v1_p0.usda"), self.name("v1_p1.usda")])

        def swap(m):
            x, y, z = m.group(1).split(", ")
            return f"xformOp:scale = ({x}, {z}, {y})"

        def transpose(m):
            rows = [r.split(", ") for r in re.findall(r"\(([^()]+)\)", m.group(1))]
            return "xformOp:transform = ( " + ", ".join("(" + ", ".join(c) + ")" for c in zip(*rows)) + " )"
        for k in (0, 1):
            text = self.bytes(f"v1_p{k}.usda").decode()
            stage = usda.parse(text)
            self.assertEqual(len(stage.prims("Cube")), len(self.TURNS))
            self.assertTrue(all(p.name.startswith(f"p{k}_") for p in stage.prims("Cube")))
            self.assertLess(self.worst(stage, k), .002)
            for name, pattern, change in (
                    ("turn", r"xformOp:rotateY = (-?[\d.]+)", lambda m: f"xformOp:rotateY = {-float(m.group(1))}"),
                    ("sides", r"xformOp:scale = \(([^)]+)\)", swap),
                    ("matrix", r"xformOp:transform = (\( .+ \))(?=\n)", transpose)):
                with self.subTest(place=k, wrong=name):
                    wrong, count = re.subn(pattern, change, text)
                    self.assertGreater(count, 0)
                    self.assertGreater(self.worst(usda.parse(wrong), k), .1)

    def test_the_stage_and_its_frames(self):
        self.make(entry(size=[2, 0, 0], colors=[dict(rgb=[128/255] * 3, hex="", share=1)], name="same"),
                  entry(2, name="same"), cfg={k: v for k, v in TURNED.items() if k != "places"})
        self.export()
        stage, doc = self.stage(), self.json()
        self.assertEqual((stage.layer["upAxis"], stage.layer["metersPerUnit"]), ("Y", 1))
        self.assertIn(BASIS, stage.layer["doc"])
        self.assertNotIn("raft", stage.layer["doc"])
        place, = [p for p in stage.prims("Xform") if p.parent]
        self.assertEqual(place.attrs["splat:name"], "Queensboro Plaza")
        self.assertIn("Z = room V", place.attrs["splat:frame"])
        # USD writes a matrix for row vectors, the JSON for column vectors.
        for name, key in (("xformOp:transform", "worldFromRoom"), ("splat:worldFromScan", "worldFromScan")):
            self.assertEqual([list(r) for r in zip(*place.attrs[name])], doc["places"]["0"][key])
        flat, other = stage.prims("Cube")
        self.assertNotEqual(flat.name, other.name)
        self.assertEqual(flat.attrs["splat:size"], [2, 0, 0])
        self.assertEqual(flat.attrs["xformOp:scale"], [2, .001, .001])
        for channel in flat.attrs["primvars:displayColor"][0]:
            self.assertAlmostEqual(channel, .216, places=3)
        self.assertEqual(flat.attrs["splat:color"], "#808080")

    def test_a_mirrored_or_skewed_room_is_refused(self):
        for room, why in ((dict(C=[0, 0], A=[1, 0], N=[0, -1]), "mirrored or skewed"),
                          (dict(C=[0, 0], A=[.8, .6], N=[-.8, .6]), "mirrored or skewed"),
                          (dict(C=[0, 0], A=[2, 0], N=[0, 1]), "not unit length"),
                          (dict(C=[0, 0], A=[.7, .72], N=[-.72, .7]), "not unit length")):
            self.make(entry(), cfg=dict(name="Queensboro Plaza", ply="public/scene.ply", scale=1, floor=0, room=room))
            error = self.export(fail=True)
            self.assertIn("room frame", error)
            self.assertIn(why, error)
            self.assertFalse(self.folder.exists())
        self.export("--format", "csv")

    def test_the_three_formats_agree(self):
        self.make(entry(1, flags=["clipped"]), entry(2, name="caf\u00e9 \"sign\"", note="n"), entry(3, by="agent"),
                  cfg={k: v for k, v in TURNED.items() if k != "places"})
        self.export("--all")
        rows, objects = self.csv("draft_v1.csv"), self.json("draft_v1.json")["objects"]
        prims = self.stage("draft_v1.usda").prims("Cube")
        self.assertEqual((len(rows), len(objects), len(prims)), (3, 3, 3))
        for row, e, prim in zip(rows, objects, prims):
            a = prim.attrs
            self.assertEqual(
                (int(row["number"]), row["key"], row["id"], row["name"], row["kind"], float(row["confidence"]),
                 row["status"], row["flags"], row["note"], row["color"], row["colors"],
                 [float(row[f"{s}_m"]) for s in ("length", "width", "height")]),
                (a["splat:number"], prim.name, a["splat:id"], a["splat:name"], a["splat:kind"], a["splat:confidence"],
                 a["splat:status"], a["splat:flags"], a["splat:note"], a["splat:color"], a["splat:colors"], a["splat:size"]))
            self.assertEqual(
                (e["number"], e["key"], e["id"], e["name"], e["kind"], e["confidence"], e["status"], "; ".join(e["flags"]),
                 e["note"], e["size"], e["color"]),
                (a["splat:number"], prim.name, a["splat:id"], a["splat:name"], a["splat:kind"], a["splat:confidence"],
                 a["splat:status"], a["splat:flags"], a["splat:note"], a["splat:size"], a["splat:color"]))


if __name__ == "__main__":
    unittest.main()
