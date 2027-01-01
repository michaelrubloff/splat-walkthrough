"""Inventory to local inspection with visible and occluded survey cells."""
import hashlib
import json
import shutil
import numpy as np

from test_objects import BLUE, CAMERA, GRAY, Project, ROOT, SIGN, rectangle
from test_placesheet import write_ply


class InspectionTests(Project):
    def setUp(self):
        super().setUp()
        for name in ("inspection", "gfxplace", "capture", "captureviews", "capture_poses",
                     "capture_align", "objects_repaint", "scanin"):
            shutil.copyfile(ROOT / "core/tools" / (name+".py"), self.root / "tools" / (name+".py"))
        points = np.vstack([rectangle([0, 0, 1.5], [1, 0, .5], 0, BLUE, .012),
                            rectangle([0, .015, 1.5], [5, 0, 3], 0, GRAY, .018)])
        write_ply(self.scan, points[:, 3:], .99, xyz=points[:, [0, 2, 1]], scales=np.full((len(points), 3), -4.))
        self.write("src/generated/survey.json", [CAMERA, dict(CAMERA, x=.2)])
        self.write("names.json", [dict(SIGN, name="sign", kind="sign")])
        self.cli("add", "--batch", "names.json")
        self.before = self.file.read_bytes()
        self.output = self.root / "out" / "report"

    def inspect(self, *args, fail=False):
        return self.process("tools/inspection.py", "sign", "--label", "<Valve & gate>", "--out", "out/report", *args,
                            fail=fail)

    def test_report_is_private_escaped_and_never_replaced(self):
        self.inspect()
        data = json.loads((self.output/"inspection.json").read_bytes())
        self.assertFalse(data["approved"])
        self.assertEqual(data["provenance"]["scanSha256"], hashlib.sha256(self.scan.read_bytes()).hexdigest())
        self.assertEqual(len(data["views"]), 2)
        self.assertNotIn(str(self.root), str(data))
        self.assertAlmostEqual(data["sizeM"][0], 1, delta=.05)
        page = (self.output / "index.html").read_text("utf8")
        self.assertIn("&lt;Valve &amp; gate&gt;", page)
        self.assertNotIn("<Valve", page)
        for name, digest in data["files"].items():
            self.assertEqual(digest, hashlib.sha256((self.output/name).read_bytes()).hexdigest())
        self.assertIn("new report folder", self.inspect(fail=True))
        self.assertEqual(self.file.read_bytes(), self.before)

    def test_project_root_with_alias(self):
        self.process("-c", """
import sys
sys.path.insert(0, 'tools')
import inspection
# A different spelling of the same directory, even where symlinks require privileges.
inspection.inventory.ROOT = inspection.inventory.ROOT / 'tools' / '..'
inspection.main()
""", "sign", "--label", "Valve", "--out", "out/report")
        self.assertTrue((self.output / "index.html").exists())

    def test_rejects_stale_and_unaligned_reports(self):
        self.inspect("--capture", fail=True)
        self.write("src/generated/survey.json", [dict(CAMERA, x=9)])
        self.assertIn("Survey cameras changed", self.inspect(fail=True))
        self.assertFalse(self.output.exists())
        self.assertEqual(self.file.read_bytes(), self.before)
