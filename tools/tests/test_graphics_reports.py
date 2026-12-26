import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from test_roadsurface import write_ply


ROOT = Path(__file__).resolve().parents[2]


class GraphicsReportTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        parent = Path(folder.name)
        # the tools this test starts decode the scan: keep their shared cache out of the home folder
        cache = mock.patch.dict("os.environ", SPLAT_CACHE=str(parent / "cache"))
        cache.start()
        self.addCleanup(cache.stop)
        ply = parent / "scan.ply"
        write_ply(ply, [[0, 0, -2]], [[0.5, 0.5, 0.5]])
        subprocess.run([sys.executable, "-I", ROOT / "tools/new_scan.py", "--name", "film", "--engine", "remotion",
                        "--ply", ply], check=True, capture_output=True, timeout=10)
        self.project = parent / "film"

    def export_items(self, expression):
        items = self.project / "src/gfxItems.ts"
        source = (ROOT / "core/src/gfxItems.ts").read_text(encoding="utf-8")
        sentinel = "// gfx-add: new entries go above this line"
        self.assertEqual(source.count(sentinel), 1)
        items.write_text(source.replace(sentinel, "..." + expression + ","), encoding="utf-8")
        # Use the review installation of three for a freshly generated project.
        loader = """import { registerHooks } from 'node:module';
            registerHooks({ resolve(id, ctx, next) {
                return next(id, id === 'three' ? {...ctx, parentURL: process.argv[1]} : ctx);
            } });
            await import('./scripts/export-gfx.mts');"""
        return subprocess.run(["node", "--input-type=module", "-e", loader, (ROOT / "review/package.json").as_uri()],
                              cwd=self.project, text=True, capture_output=True, timeout=20)

    def test_coverage_skips_ground_items_and_uses_each_arrow_pose(self):
        out = self.project / "tools/out"
        out.mkdir(exist_ok=True)
        def face(x):
            return {"center": [x, 0, -4], "corners": [[x + dx, dy, -4] for dy in (-0.02, 0.02) for dx in (-0.02, 0.02)]}

        items = [dict(face(0), kind=kind, name=kind, done=0, f1=2, inFrame=[1, 1]) for kind in ("route", "paint", "arrow")]
        items[-1]["coverageFaces"] = {"0": face(0), "1": face(4)}
        (out / "gfx_projection.json").write_text(json.dumps({"fps": 4, "cam": [[0, 0, 0]] * 2, "items": items}))
        run = subprocess.run([sys.executable, "-I", "tools/gfxcover.py", "--min", "0.5"], cwd=self.project,
                             text=True, capture_output=True, timeout=15)
        self.assertEqual(run.returncode, 0, run.stderr)
        for kind in ("route", "paint"):
            self.assertIn(f'{kind} "{kind}": not tested (it lies on the ground); look at stills along it', run.stdout)
        self.assertIn("nothing in front at 1 of them (first 0.25 s, last 0.25 s)", run.stdout)

    def test_export_checks_designs_and_warns_once_for_unknown_theme_words(self):
        scene = self.project / "src/scene.json"
        config = json.loads(scene.read_bytes())
        config["theme"] = "winter evening evening"
        scene.write_text(json.dumps(config), encoding="utf-8")
        bad = self.export_items('[{ ...EXAMPLE[0], design: "typo" }]')
        self.assertNotEqual(bad.returncode, 0)
        self.assertIn('no design "typo" for label; try: classic', bad.stderr)
        good = self.export_items('[{ ...EXAMPLE[0], design: "classic" }]')
        self.assertEqual(good.returncode, 0, good.stderr)
        self.assertIn("unknown theme words: evening", good.stderr)
        self.assertEqual(good.stderr.count("evening"), 1)
        classic, = json.loads((self.project / "tools/out/gfx_projection.json").read_bytes())["items"]
        self.assertNotIn("blurPx", classic)

    def test_export_leaves_out_a_word_made_of_the_scans_splats(self):
        word = ('{ kind: "gather", name: "Uptown word", t0: 0.5, until: 2, at: { u: 2, v: 0, y: 1.8 }, faceToward: { u: 2, v: 5 }, '
                'figure: { lines: ["UPTOWN"] }, w: 2, h: 0.5, source: { at: { u: 2, v: 1, y: 0 }, radius: 1 } } as any')
        said = "1 graphic(s) made of the scan's own splats: not projected here"
        both = self.export_items(f"[EXAMPLE[0], {word}]")
        self.assertEqual(both.returncode, 0, both.stderr)
        self.assertIn(said, both.stdout)
        film = json.loads((self.project / "tools/out/gfx_projection.json").read_bytes())
        self.assertEqual([item["kind"] for item in film["items"]], ["label"])
        alone = self.export_items(f"[{word}]")
        self.assertEqual(alone.returncode, 0, alone.stderr)
        self.assertIn(said, alone.stdout)
        self.assertNotIn("splats", self.export_items("[EXAMPLE[0]]").stdout)

    def test_export_measures_blur_only_for_letters_drawn_in_the_solid_pass(self):
        blade = '{kind: "blade", name: "%s", design: "%s", t0: 0, at: {u: 2, v: 0, y: 1.6}, normal: {u: 0, v: 1}, text: "West"}'
        run = self.export_items("[" + ", ".join(blade % (d, d) for d in ("lightbox", "edgeLit")) + ", EXAMPLE[0]]")
        self.assertEqual(run.returncode, 0, run.stderr)
        film = json.loads((self.project / "tools/out/gfx_projection.json").read_bytes())
        solid, etched, classic_in_fit_scene = film["items"]
        self.assertEqual(len(film["focus"]), film["frames"])
        self.assertEqual(len(solid["blurPx"]), len(solid["caps"]))
        self.assertGreater(max(solid["blurPx"]), 0)
        self.assertNotIn("blurPx", etched)
        self.assertEqual(etched["seeThroughLetters"], "etching")
        self.assertIn("blurPx", classic_in_fit_scene)

    def test_export_names_the_lights_merged_to_keep_a_film_at_eight(self):
        arrows = ", ".join(f'{{ kind: "arrow", name: "lit-{i + 1}", design: "lightTube", t0: 0, '
                           f'at: {{u: {u}, v: 0, y: 1.5}}, ground: 0, target: {{u: {u}, v: 2}} }}'
                           for i, u in enumerate([0, 3, 3.4, 6, 9, 12, 15, 18, 21]))
        run = self.export_items(f"[{arrows}]")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn("\nlights: 8 (merged: lit-2+lit-3)\n", run.stdout)
        few = self.export_items('[{ kind: "arrow", name: "lit", design: "lightTube", t0: 0, '
                                'at: {u: 0, v: 0, y: 1.5}, ground: 0, target: {u: 0, v: 2} }]')
        self.assertEqual(few.returncode, 0, few.stderr)
        self.assertNotIn("lights:", few.stdout)

    def test_export_reports_a_screen_with_its_clip_and_takes_its_shape_from_the_manifest(self):
        frames = self.project / "public/screens/square"
        frames.mkdir(parents=True)
        (frames / "manifest.json").write_text(json.dumps({"fps": 30, "count": 12, "w": 512, "h": 512,
                                                          "avg": [[0.2, 0.2, 0.2]] * 12}), encoding="utf-8")
        screen = ('{ kind: "screen", name: "tv", design: "bezel", t0: 1, at: {u: 0, v: -3, y: 1.6}, mount: "wall", '
                  'normal: {u: 0, v: 1}, w: 1.6, src: "%s", loop: true }')
        run = self.export_items(f"[{screen % 'square'}]")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn('screen "tv": draws 1.00-1.60 s', run.stdout)
        self.assertIn('  bezel, picture 1.60 x 1.60 m, 1.63 x 1.64 m in all, on the wall, front 0.112 m off it, '
                      'clip "square" 12 frames at 30 fps from 1.60 s, looping', run.stdout)
        item, = json.loads((self.project / "tools/out/gfx_projection.json").read_bytes())["items"]
        self.assertEqual(item["kind"], "screen")
        ys = [corner[1] for corner in item["corners"]]
        self.assertAlmostEqual(max(ys) - min(ys), 1.6 + 0.014 + 0.022, places=6)  # the square clip's shape, with its bezel
        missing = self.export_items(f"[{screen % 'later'}]")
        self.assertEqual(missing.returncode, 0, missing.stderr)
        self.assertIn('no public/screens/later/manifest.json yet: add the clip with gfx-add --src', missing.stdout)

    def test_export_records_the_moving_face_for_each_visible_settled_arrow_frame(self):
        run = self.export_items('[{ kind: "arrow", name: "marker", t0: 0, at: {u: 5, v: 0, y: 1.5}, '
                                'ground: 0, target: {u: 5, v: 2}, size: 0.8 }]')
        self.assertEqual(run.returncode, 0, run.stderr)
        item, = json.loads((self.project / "tools/out/gfx_projection.json").read_bytes())["items"]
        faces = item["coverageFaces"]
        self.assertEqual(set(faces), {str(f) for f in range(item["done"], item["f1"]) if item["inFrame"][f]})
        self.assertGreater(len({face["center"][1] for face in faces.values()}), 1)
        for face in faces.values():
            self.assertEqual(len(face["corners"]), 4)
