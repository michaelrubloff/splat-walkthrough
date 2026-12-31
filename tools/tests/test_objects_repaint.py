"""Read-only inventory export and depth membership for local Repaint studies."""
import base64
import io
import shutil
from pathlib import Path

import numpy as np
from PIL import Image

from test_objects import Project, ROOT


class Repaint(Project):
    def setUp(self):
        super().setUp()
        self.inventory()
        self.doc = self.read()
        self.doc["objects"][0]["views"] = [
            dict(survey=i, camera=dict(x=-1, z=z, h=.5, pitch=0, yaw=0, hfov=68)) for i, z in enumerate([0, .5])
        ]
        self.doc["objects"][0]["confirmed"] = None
        self.write(self.file, self.doc)
        self.script_name = "tools/objects_repaint.py"
        shutil.copyfile(ROOT / "core" / self.script_name, self.root / self.script_name)
        self.dest = self.root / "preview.repaint"

    def test_two_views_from_a_draft_keep_input_bytes(self):
        before = {p: p.read_bytes() for p in [self.scan, self.file, self.root/"src/objects/bench.json"]}
        self.process(self.script_name, "bench", "--out", self.dest.name)
        d = self.read(self.dest)
        self.assertEqual((d["format"], d["version"]), ("splat-repaint", 1))
        item, = d["objects"]
        self.assertEqual((item["id"], len(item["views"])), ("bench", 2))
        for frame in item["views"]:
            rgb, selected, weight = np.split(np.asarray(Image.open(io.BytesIO(base64.b64decode(frame["png"])))), 3, axis=1)
            self.assertEqual(rgb.shape, (180, 320, 3))
            np.testing.assert_array_equal(rgb, selected)
            self.assertGreater(weight.max(), 128)
        self.assertEqual(before, {p: p.read_bytes() for p in before})

    def test_render_binding_filtered_rows_and_stale_selection(self):
        head, body = self.scan.read_bytes().split(b"end_header\n")
        count = len(self.points)
        verts = np.zeros((count+1, 14), "<f4")
        verts[1:, :10] = np.frombuffer(body, "<f4").reshape(-1, 10)
        verts[:, 10] = 1
        verts[0, 6] = -10
        head = head.replace(b"vertex 8", b"vertex 9")
        extra = "".join(f"property float rot_{i}\n" for i in range(4)) + "end_header\n"
        self.scan.write_bytes(head + extra.encode() + verts.tobytes())
        self.cli("check")
        updated = self.read()
        updated["objects"][0]["views"] = self.doc["objects"][0]["views"]
        self.write(self.file, updated)
        self.process(self.script_name, "bench", "--out", self.dest.name)
        entry, = self.read(self.dest)["objects"]
        paint = dict(color="#007ecc", highlights=80, strength=90, brightness=0, edge=100)
        preset = dict(format="splat-repaint-look", version=1, id="bench", mask=entry["mask"], paint=paint)
        self.write("blue.json", preset)
        args = (self.script_name, "bench", "--finish", "blue.json", "--out")
        self.process(*args, "src/looks/finish.json")
        look = self.read("src/looks/finish.json")
        repaint, = look["repaint"]
        self.assertEqual(repaint["rows"], list(range(1, count+1)))
        self.assertEqual(repaint["vertices"], count+1)
        self.assertNotIn("edge", repaint["paint"])
        self.process(*args, "src/looks/finish.json", fail=True)
        self.write("blue.json", dict(preset, mask="a"*64))
        self.assertIn("saved mask", self.process(*args, "src/looks/other.json", fail=True))
        self.assertFalse((self.root / "src/looks/other.json").exists())

    def test_depth_occluder_limits_selected_contribution(self):
        self.script("""
cloud = o.Cloud(0)
cloud.points = np.array([[2.,0.,0.],[1.,0.,0.]])
cloud.raw = cloud.raw[:2].copy()
cloud.raw['op'] = [.8,.75]
cloud.raw['r'] = [1.,0.]
cloud.raw['g'] = [0.,1.]
cloud.raw['b'] = 0.
camera = dict(x=0., z=0., h=0., pitch=0., yaw=0., hfov=70.)
before = o.views.blend(cloud, camera)[2]
rgb, layer, w = o.views.blend(cloud, camera, membership=np.array([True,False]))
np.testing.assert_array_equal(before, rgb)
np.testing.assert_allclose(layer.sum(axis=(0,1)), [.2,0.,0.])
np.testing.assert_allclose(rgb.sum(axis=(0,1)), [.2,.75,0.])
np.testing.assert_allclose(w.sum(), .2)
""")

    def test_near_and_fully_opaque_members_export_valid_layers(self):
        self.script("""
import objects_repaint as repaint
cloud = o.Cloud(0)
cloud.points = np.array([[1.,0.,0.],[2.,0.,0.]])
cloud.raw = cloud.raw[:2].copy()
cloud.raw['r'] = [1.,0.]
cloud.raw['g'] = [0.,1.]
cloud.raw['b'] = 1.
camera = dict(x=0., z=0., h=0., pitch=0., yaw=0., hfov=70.)
for opacity in (1., .9999):
    cloud.raw['op'] = [opacity,.9]
    near,far = cloud.raw['op'].astype(float)
    total = near + (1.-near)*far
    rgb, layer, w = o.views.blend(cloud, camera, membership=np.ones(2,bool))
    np.testing.assert_allclose(rgb.sum(axis=(0,1)), [near,(1.-near)*far,total],atol=1e-12)
    np.testing.assert_array_equal(o.views.blend(cloud, camera)[2], rgb)
    np.testing.assert_array_equal(layer, rgb)
    np.testing.assert_allclose(w.sum(), total, atol=1e-12)
    assert w.max() <= 1.
    repaint.view("High opacity",rgb,layer,w)
""")

    def test_opaque_occluder_hides_members_only_in_its_cell(self):
        self.script("""
cloud = o.Cloud(0)
cloud.points = np.array([[1.,0.,0.],[2.,0.,0.],[3.,0.,0.],[1.,.25,0.]])
cloud.raw = cloud.raw[:4].copy()
cloud.raw['op'] = [1.,.9,1.,.75]
cloud.raw['r'] = [1.,0.,0.,0.]
cloud.raw['g'] = [0.,1.,1.,0.]
cloud.raw['b'] = [0.,0.,0.,1.]
camera = dict(x=0., z=0., h=0., pitch=0., yaw=0., hfov=70.)
rgb, layer, w = o.views.blend(cloud, camera, membership=np.array([False,True,True,True]))
np.testing.assert_array_equal(rgb.sum(axis=(0,1)), [1.,0.,.75])
np.testing.assert_array_equal(layer.sum(axis=(0,1)), [0.,0.,.75])
np.testing.assert_array_equal(w.sum(), .75)
""")

    def test_stale_unknown_and_repeated_ids(self):
        for ids in [("bin",), ("bench", "bench")]:
            self.process(self.script_name, *ids, "--out", self.dest.name, fail=True)
            self.assertFalse(self.dest.exists())
        self.cfg["floor"] += 1
        self.write("src/scene.json", self.cfg)
        self.assertIn("stale", self.process(self.script_name, "bench", "--out", self.dest.name, fail=True))
        self.assertFalse(self.dest.exists())

    def test_preserve_prior_files_and_reject_output_escape(self):
        for path in ["../outside.repaint", "src/objects.json"]:
            self.assertIn("unused", self.process(self.script_name, "bench", "--out", path, fail=True))
        self.dest.write_bytes(b"earlier")
        self.process(self.script_name, "bench", "--out", self.dest.name, fail=True)
        self.assertEqual(self.dest.read_bytes(), b"earlier")
