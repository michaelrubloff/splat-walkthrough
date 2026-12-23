import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

from test_roadsurface import write_ply


TOOLS = Path(__file__).resolve().parents[2] / "core/tools"


class GfxCoverJsonTests(unittest.TestCase):
    def test_json_contains_the_original_samples_and_preserves_stdout(self):
        deadline = time.monotonic() + 20
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            env = dict(os.environ, SPLAT_CACHE=str(root / "cache"))
            out = root / "tools/out"
            out.mkdir(parents=True)
            (root / "src").mkdir()
            for script in ("gfxcover.py", "scene.py"):
                shutil.copyfile(TOOLS / script, out.parent / script)
            write_ply(root / "scan.ply", [[0, 0, -2]], [[0.5, 0.5, 0.5]])
            (root / "src/scene.json").write_text('{"ply":"scan.ply","scale":1,"floor":0}', encoding="utf-8")

            def face(x):
                return {"center": [x, 0, -4], "corners": [
                    [x + dx, dy, -4] for dy in (-0.01, 0.01) for dx in (-0.01, 0.01)
                ]}

            items = [dict(face(0), kind=k, name=k, done=1, f1=8, inFrame=[1] * 8)
                     for k in ("route", "paint", "arrow", "title")]
            items[2].update(coverageFaces={"1": face(0), "5": face(4)}, inFrame=[1, 1, 1, 0, 1, 1, 1, 0])
            items[3]["done"] = 8
            projection = {"fps": 8, "frames": 8, "cam": [[0, 0, 0]] * 8, "items": items}
            (out / "gfx_projection.json").write_text(json.dumps(projection), encoding="utf-8")

            def run(*args):
                return subprocess.run([sys.executable, "-I", "tools/gfxcover.py", "--min", "0.5", *args],
                                      cwd=root, env=env, capture_output=True, check=True,
                                      timeout=deadline - time.monotonic()).stdout

            output = out / "coverage samples.json"
            original = run()
            self.assertFalse(output.exists())
            self.assertEqual(original.decode("ascii").splitlines(), [
                "", 'route "route": not tested (it lies on the ground); look at stills along it',
                "", 'paint "paint": not tested (it lies on the ground); look at stills along it',
                "", 'arrow "arrow":',
                "  finished and in frame at 2 sampled moments; nothing in front at 1 of them (first 0.62 s, last 0.62 s)",
                "  something in the scan is in front from 0.12 to 0.12 s; at most 100% of its test points covered "
                "(at 0.12 s). Look at stills there.",
                "", 'title "title":', "  never finished and in frame (see scripts/export-gfx.mts)",
            ])
            self.assertEqual(run("--json", str(output)), original)
            self.assertTrue(output.is_file(), "--json must write the requested report")
            self.assertEqual(json.loads(output.read_bytes()), {"fps": 8, "step": 2, "items": [
                {"name": "route", "kind": "route", "ground": True, "rows": []},
                {"name": "paint", "kind": "paint", "ground": True, "rows": []},
                {"name": "arrow", "kind": "arrow", "ground": False, "rows": [[0.125, 1], [0.625, 0]]},
                {"name": "title", "kind": "title", "ground": False, "rows": []},
            ]})

    def test_a_screen_is_read_as_an_upright_piece(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            env = dict(os.environ, SPLAT_CACHE=str(root / "cache"))
            out = root / "tools/out"
            out.mkdir(parents=True)
            (root / "src").mkdir()
            for script in ("gfxcover.py", "scene.py"):
                shutil.copyfile(TOOLS / script, out.parent / script)
            write_ply(root / "scan.ply", [[0, 0, -2]], [[0.5, 0.5, 0.5]])
            (root / "src/scene.json").write_text('{"ply":"scan.ply","scale":1,"floor":0}', encoding="utf-8")
            face = {"center": [0, 1.6, -4], "corners": [[dx, 1.6 + dy, -4] for dy in (0.45, -0.45) for dx in (-0.8, 0.8)]}
            projection = {"fps": 8, "frames": 8, "cam": [[0, 1.6, 0]] * 8,
                          "items": [dict(face, kind="screen", name="tv", done=1, f1=8, inFrame=[1] * 8)]}
            (out / "gfx_projection.json").write_text(json.dumps(projection), encoding="utf-8")
            run = subprocess.run([sys.executable, "-I", "tools/gfxcover.py", "--min", "0.5", "--json", "tools/out/c.json"],
                                 cwd=root, env=env, capture_output=True, text=True, timeout=20)
            self.assertEqual(run.returncode, 0, run.stderr)
            self.assertIn('screen "tv":', run.stdout)
            self.assertNotIn("lies on the ground", run.stdout)
            item, = json.loads((out / "c.json").read_bytes())["items"]
            self.assertEqual((item["kind"], item["ground"]), ("screen", False))
            self.assertTrue(item["rows"], "its face is sampled")

    def test_projection_tests_one_piece_before_it_is_written(self):
        # gfx-add tests a piece before writing it, to choose the moment it is read from: --projection names its probe,
        # and the film's own projection is neither read nor needed
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            env = dict(os.environ, SPLAT_CACHE=str(root / "cache"))
            out = root / "tools/out"
            (out / "gfx").mkdir(parents=True)
            (root / "src").mkdir()
            for script in ("gfxcover.py", "scene.py"):
                shutil.copyfile(TOOLS / script, out.parent / script)
            write_ply(root / "scan.ply", [[0, 1.6, -2]], [[0.5, 0.5, 0.5]])
            (root / "src/scene.json").write_text('{"ply":"scan.ply","scale":1,"floor":0}', encoding="utf-8")
            face = {"center": [0, 1.6, -4], "corners": [[dx, 1.6 + dy, -4] for dy in (0.01, -0.01) for dx in (-0.01, 0.01)]}
            # frames 0-3 the lens looks past the splat at 2 m; frames 4-7 it stands beyond it, 1 m from the face
            cams = [[0, 1.6, 0]] * 4 + [[0, 1.6, -2.8]] * 4
            probe = {"fps": 8, "frames": 8, "cam": cams,
                     "items": [dict(face, kind="sign", name="exit", f0=0, done=0, f1=8, inFrame=[1] * 8)]}
            (out / "gfx/reading-probe.json").write_text(json.dumps(probe), encoding="utf-8")
            run = subprocess.run([sys.executable, "-I", "tools/gfxcover.py", "--min", "0.5", "--projection",
                                  "tools/out/gfx/reading-probe.json", "--json", "tools/out/gfx/reading-cover.json"],
                                 cwd=root, env=env, capture_output=True, text=True, timeout=20)
            self.assertEqual(run.returncode, 0, run.stderr)
            self.assertFalse((out / "gfx_projection.json").exists())
            item, = json.loads((out / "gfx/reading-cover.json").read_bytes())["items"]
            self.assertEqual(item["rows"], [[0.0, 1.0], [0.25, 1.0], [0.5, 0.0], [0.75, 0.0]])
            # Taken away before frame 4, where it first clears the splat. Only the optional timing probe sees it.
            probe["items"][0].update(f1=4, inFrame=[1]*4 + [0]*4, sharpRuns=[[0, 8]])
            (out / "gfx/reading-probe.json").write_text(json.dumps(probe), encoding="utf-8")
            subprocess.run(run.args, cwd=root, env=env, capture_output=True, check=True, timeout=20)
            item, = json.loads((out / "gfx/reading-cover.json").read_bytes())["items"]
            self.assertEqual(item["rows"], [[0.0, 1.0], [0.25, 1.0]])
            self.assertEqual(item["sharpClearRuns"], [[4, 8]])
            missing = subprocess.run([sys.executable, "-I", "tools/gfxcover.py", "--projection"],
                                     cwd=root, env=env, capture_output=True, text=True, timeout=20)
            self.assertNotEqual(missing.returncode, 0)
            self.assertIn("--projection needs a path", missing.stderr)
