import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
PREFLIGHT = ROOT / "tools" / "preflight.py"


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def make_base_project(root: Path, *, radix: bool) -> None:
    write(root / "public" / "scene.ply", "ply\nformat ascii 1.0\nelement vertex 0\nend_header\n")
    write(root / "src" / "scene.json", json.dumps({"scale": 1, "flipX": False, "rot": [0, 0, 0], "floor": 0}))
    write(
        root / "src" / "shape.ts",
        "export const maxSplatRadius = (width: number, height: number) => 512 * Math.min(width, height) / 1080;\n",
    )
    write(
        root / "src" / "blocking.ts",
        'export const SHAPE = "16:9";\nexport const LENS_MODE = "diagonal";\nexport const TURN_PEAK_DEG = 30;\n',
    )
    write(
        root / "src" / "motion.ts",
        (ROOT / "core/src/motion.ts").read_text(encoding="utf8"),
    )
    if radix:
        write(
            root / "src" / "phone.ts",
            'export const ENGINE_KIND = "radix";\n'
            "const cfg = { maxPixelRadius: maxSplatRadius(width, height) };\n"
            "const apertureFor = () => 0;\n"
            "const focusBand = 0.2;\n",
        )
    else:
        write(
            root / "src" / "phone.ts",
            "const cfg = { maxPixelRadius: maxSplatRadius(width, height) };\n"
            "const apertureAngle = 0;\n"
            "const focusBand = 0.2;\n",
        )


def run_preflight(project: Path, *, use_node: bool = False) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-I", str(PREFLIGHT), str(project), *([] if use_node else ["--no-node"])],
        text=True,
        capture_output=True,
        timeout=15,
    )


def status_lines(stdout: str, tag: str) -> list[str]:
    return [line for line in stdout.splitlines() if tag in line]


class PreflightEngineTests(unittest.TestCase):
    def test_default_legacy_and_chosen_height(self):
        project = self.make_dir()
        make_base_project(project, radix=True)
        write(project / "scripts/hf-build.mts", "// build\n")

        def height(expected, value, node=False):
            lines = status_lines(run_preflight(project, use_node=node).stdout, "[height]")
            self.assertTrue(any(line.startswith(expected) and value in line for line in lines), lines)

        height("PASS", "1.64")
        for ending in ["", " // chosen", " /* chosen */", " as const;", " as const // chosen", ";"]:
            with self.subTest(ending=ending):
                write(project / "src/blocking.ts", f"export const WALK_LENS_HEIGHT = 1.5{ending}\n")
                height("PASS", "chosen lens height 1.50")
        if shutil.which("node"):
            script = project / "scripts/camheight.mts"
            write(script, 'console.log("median 1.51")')
            height("PASS", "1.51", True)
            write(script, 'console.log("median 1.65")')
            height("FAIL", "1.65", True)
        write(project / "src/blocking.ts", "")
        write(project / "src/motion.ts", "const EYE_HEIGHT = 1.85; const PHONE_DROP = 0.06;")
        height("PASS", "1.79")
        write(project / "src/motion.ts", "const EYE_HEIGHT = 1.55; const PHONE_DROP = 0.06;")
        height("FAIL", "1.49")

    @unittest.skipUnless(shutil.which("node") and (ROOT / "review/node_modules/three").is_dir(), "requires Review")
    def test_camheight_checks_the_chosen_height(self):
        with tempfile.TemporaryDirectory(dir=ROOT / "review") as folder:
            root = Path(folder)
            write(root / "scripts/camheight.mts", (ROOT / "core/scripts/camheight.mts").read_text(encoding="utf8"))
            write(root / "src/motion.ts", """
export const DURATION_S = 1, camPositionAt = () => ({y:1.5});
export const virtQuatAt = () => ({x:0,y:0,z:0,w:1});
export const timelineForTools = () => ({perFrame:Array(30).fill({floor:0}),move:"walk"});
""")
            for target, expected in [(1.5, 0), (1.8, 1)]:
                write(root / "src/blocking.ts", f"export const WALK_LENS_HEIGHT = {target};")
                result = subprocess.run(["node", "scripts/camheight.mts"], cwd=root, timeout=15, capture_output=True)
                self.assertIn(b"median 1.500", result.stdout, result.stderr)
                self.assertEqual(result.returncode, expected)

    def test_preview_marker_in_a_referenced_ply_header_stops_preflight(self):
        project = self.make_dir()
        make_base_project(project, radix=True)
        write(project / "scripts/hf-build.mts", "// build\n")
        write(project / "src/places.ts", "")
        write(project / "src/generated/floors.json", "[]")
        write(project / "src/scene.json", json.dumps({"sky": "sky.ply", "added": ["extra.ply"],
                                                      "places": [{"name": "B", "file": "next.ply"}]}))
        mark = b"comment splat-walkthrough preview copy, not for final renders\n"
        header = b"ply\nformat binary_little_endian 1.0\n"
        end = b"element vertex 0\nend_header\n"
        files = [project / "public" / name for name in ("scene.ply", "next.ply", "sky.ply", "extra.ply")]
        for p in files:
            p.write_bytes(header + mark.rstrip() + b" (sample)\n" + end + mark)
        (project / "public/unrelated.ply").write_bytes(header + mark + end)
        self.assertEqual(status_lines(run_preflight(project).stdout, "[preview-copy]"), [])
        for i, p in enumerate(files):
            p.write_bytes((header + mark + end).replace(b"\n", b"\r\n" if i % 2 else b"\n"))
        result = run_preflight(project)
        self.assertEqual(result.returncode, 1)
        refused = status_lines(result.stdout, "[preview-copy]")
        self.assertEqual(len(refused), len(files), result.stdout)
        for p in files:
            self.assertTrue(any(s.startswith("FAIL") and p.name in s for s in refused))

    def test_spark_fixture_refuses_fitted_graphics(self) -> None:
        project = self.make_dir()
        shutil.copytree(ROOT / "review/test/fixtures/spark-minimal", project, dirs_exist_ok=True)
        for kind, fields, fit in [("arrow", "", False), ("paint", "", False),
                                  ("route", ', design: "lightPath"', False), ("sign", "", True),
                                  ("sign", ', design: "lightbox"', False), ("sign", ', design: "enamel"', False),
                                  ("neon", ', text: "Open"', False), ("neon", ', design: "bareTube", shape: "heart"', False),
                                  ("board", ', message: ["Gate 7"]', False), ("board", ', design: "splitFlap"', False),
                                  ("board", ', design: "discWall"', False),
                                  ("blade", ', text: "Chemist"', False), ("blade", ', design: "wroughtIron", text: "Bar"', False),
                                  ("pylon", "", False), ("pylon", ', design: "parkTimber"', False),
                                  ("pylon", ', design: "glassSteel"', False), ("pylon", ', design: "digital"', False),
                                  ("marquee", ', text: "Open"', False), ("marquee", ', design: "carnival", text: "Open"', False),
                                  ("marquee", ', design: "cagedIndustrial", text: "Open"', False),
                                  ("screen", ', src: "clip"', False), ("screen", ', design: "bezel"', False),
                                  ("screen", ', design: "crtStack"', False),
                                  ("festoon", "", False), ("festoon", ', design: "opal"', False),
                                  ("lantern", "", False), ("lantern", ', design: "paper"', False),
                                  ("label", ', design: "alternate"', False), ("label", ', design: "callout"', False),
                                  ("label", ', design: "placard"', False), ("ticker", ', design: "fullColor"', False),
                                  ("ticker", ', design: "newsCrawl"', False), ("future", "", False)]:
            with self.subTest(kind=kind):
                write(project / "src/gfxItems.ts", 'export const GFX = { '
                      f'items: [{{kind: "{kind}"{fields}}}], fit: {str(fit).lower()} }};\n')
                result = run_preflight(project)
                self.assertEqual(result.returncode, 1)
                self.assertIn(f"graphics kind {kind} (and the fitting layer) needs the Radix engine in Remotion or HyperFrames",
                              result.stdout)

        gfx = project / "src/gfxItems.ts"
        write(gfx, 'export const GFX = {items: [{kind: "sign"}, {kind: "sign", design: "classic"}, {kind: "label"}, '
              '{kind: "label", design: "classic"}, {kind: "ticker"}, {kind: "ticker", design: "classic"}], fit: false};\n')
        self.assertFalse(status_lines(run_preflight(project).stdout, "[gfx]"))
        write(gfx, 'const unused = {kind: "paint"};\n'
              'export const GFX = {items: [/* {kind: "arrow"} */ {kind: "route", design: "ribbon", '
              'fx: [{kind: "ripple"}]}], fit: false};\n')
        self.assertFalse(status_lines(run_preflight(project).stdout, "[gfx]"))
        write(gfx, 'const route = {kind: "route", design: "ribbon"};\n'
              'export const GFX = {items: [route, {kind: "arrow"}]};\n')
        self.assertIn("graphics kind arrow (and the fitting layer)", run_preflight(project).stdout)
        write(gfx, 'const route = {kind: "route", design: "paintedLane"};\n'
              'export const GFX = {items: [route]};\n')
        self.assertIn("graphics kind route (and the fitting layer)", run_preflight(project, use_node=True).stdout)

    def test_spark_fixture_refuses_radix_effects(self) -> None:
        project = self.make_dir()
        shutil.copytree(ROOT / "review/test/fixtures/spark-minimal", project, dirs_exist_ok=True)
        blocking = project / "src/blocking.ts"
        starter = blocking.read_text(encoding="utf-8")
        for kind in ("pattern", "morph", "grade"):
            write(blocking, starter.replace("EFFECTS: FxCue[] = []", f'EFFECTS: FxCue[] = [{{kind: "{kind}"}}]'))
            result = run_preflight(project)
            self.assertEqual(result.returncode, 1)
            self.assertIn("pattern, morph and grade effects need the Radix engine", result.stdout)

    def test_added_file_is_named_even_without_node_and_playcanvas_refuses_it(self) -> None:
        project = self.make_dir()
        make_base_project(project, radix=True)
        write(project / "src/places.ts", "// places\n")
        write(project / "src/generated/floors.json", "[]")
        adapter = project / "scripts/hf-build.mts"
        write(adapter, "// HyperFrames adapter\n")
        scene = project / "src/scene.json"
        cfg = json.loads(scene.read_bytes())
        write(scene, json.dumps(dict(cfg, added=["../snow.ply"])))
        self.assertIn("added must list PLY filenames", run_preflight(project).stdout)
        write(scene, json.dumps(dict(cfg, added=["snow.ply"])))
        self.assertIn("added file: public/snow.ply", run_preflight(project).stdout)
        shutil.copyfile(project / "public/scene.ply", project / "public/snow.ply")
        self.assertNotIn("added file", run_preflight(project).stdout)
        adapter.unlink()
        write(project / "src/pc/app.ts", "// PlayCanvas app\n")
        write(project / "scripts/pc-render.mts", "// PlayCanvas adapter\n")
        self.assertIn("added files and builtSnow", run_preflight(project).stdout)

    def test_playcanvas_refuses_morph_even_with_radix_phone_in_shared_core(self) -> None:
        project = self.make_dir()
        make_base_project(project, radix=True)
        write(project / "scripts/pc-render.mts", "// PlayCanvas adapter\n")
        blocking = project / "src/blocking.ts"
        starter = blocking.read_text(encoding="utf-8")
        write(blocking, starter + '\nexport const EFFECTS = [ /* {kind:"pattern"} */ ];\n')
        self.assertNotIn("pattern, morph and grade effects need the Radix engine", run_preflight(project).stdout)
        write(blocking, starter + '\nexport const EFFECTS = [{kind:"morph"}];\n')
        result = run_preflight(project)
        self.assertEqual(result.returncode, 1)
        self.assertIn("pattern, morph and grade effects need the Radix engine", result.stdout)

    def make_dir(self) -> Path:
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        return Path(temp.name)

    def test_screen_footage_must_be_git_ignored(self) -> None:
        refusal = "public/screens/ must be git-ignored: the user's footage never goes in the repository"
        project = self.make_dir()
        make_base_project(project, radix=True)
        write(project / "remotion.config.ts",
              'Config.setColorSpace("bt709");\nConfig.setChromiumOpenGlRenderer("angle");\nConfig.setConcurrency(1);\n')
        write(project / "src/Walkthrough.tsx",
              "export const engineFor = (allowSoftwareGpu?: boolean) => getEngine({ onGpu: ({ software }) => "
              "{ if (software && !allowSoftwareGpu) throw new Error(); } });\n")
        # no screen yet: a reminder only, the run still passes
        res = run_preflight(project)
        self.assertEqual(res.returncode, 0, res.stdout)
        self.assertEqual([line.split()[0] for line in status_lines(res.stdout, "[screens]")], ["WARN"], res.stdout)
        self.assertNotIn(refusal, res.stdout)
        # a screen's frames, or a screen in the film, and no ignore: it stops
        write(project / "public/screens/clip/manifest.json", "{}")
        res = run_preflight(project)
        self.assertEqual(res.returncode, 1, res.stdout)
        self.assertEqual(status_lines(res.stdout, "[screens]"), [f"FAIL  {'[screens]':<18}  {refusal}"])
        shutil.rmtree(project / "public/screens")
        write(project / "src/gfxItems.ts", 'export const GFX = { items: [{ kind: "screen", name: "tv", src: "clip" }] };\n')
        self.assertIn(refusal, run_preflight(project).stdout)
        # the line every project gets from core/.gitignore passes, outside git and inside it
        write(project / ".gitignore", (ROOT / "core/.gitignore").read_text(encoding="utf-8"))
        res = run_preflight(project)
        self.assertEqual(res.returncode, 0, res.stdout)
        self.assertTrue(status_lines(res.stdout, "[screens]")[0].startswith("PASS"))
        subprocess.run(["git", "init", "-q"], cwd=project, check=True, timeout=30)
        self.assertTrue(status_lines(run_preflight(project).stdout, "[screens]")[0].startswith("PASS"))
        # inside git, git decides: an ignore that a later line takes back is no ignore
        write(project / ".gitignore", "/public/screens/\n!/public/screens/\n")
        res = run_preflight(project)
        self.assertEqual(res.returncode, 1, res.stdout)
        self.assertIn(refusal, res.stdout)

    def test_logos_must_be_git_ignored(self) -> None:
        refusal = "public/logos/ must be git-ignored: the user's logo never goes in the repository"
        project = self.make_dir()
        make_base_project(project, radix=True)
        write(project / "remotion.config.ts",
              'Config.setColorSpace("bt709");\nConfig.setChromiumOpenGlRenderer("angle");\nConfig.setConcurrency(1);\n')
        write(project / "src/Walkthrough.tsx",
              "export const engineFor = (allowSoftwareGpu?: boolean) => getEngine({ onGpu: ({ software }) => "
              "{ if (software && !allowSoftwareGpu) throw new Error(); } });\n")
        # a film with no logo hears nothing about them
        res = run_preflight(project)
        self.assertEqual((res.returncode, status_lines(res.stdout, "[logos]")), (0, []), res.stdout)
        # a folder of that name in a film that forms no logo, as an older film may have: a warning, never a stop
        write(project / "public/logos/brand.svg", "<svg/>")
        for source in (None, "// a figure can be { logo: \"mark.svg\" }\nexport const GFX = { items: [] };\n"):
            if source:
                write(project / "src/gfxItems.ts", source)
            res = run_preflight(project)
            self.assertEqual(res.returncode, 0, res.stdout)
            line, = status_lines(res.stdout, "[logos]")
            self.assertTrue(line.startswith("WARN") and "public/logos/ is not git-ignored" in line, line)
        shutil.rmtree(project / "public/logos")
        # a logo the film forms, and no ignore: it stops
        write(project / "src/gfxItems.ts",
              'export const GFX = { items: [{ kind: "gather", name: "mark", figure: { logo: "mark.svg" } }] };\n')
        self.assertIn(refusal, run_preflight(project).stdout)
        # the line every project gets passes; one for the screens' footage alone does not
        write(project / ".gitignore", "/public/screens/\n")
        self.assertIn(refusal, run_preflight(project).stdout)
        write(project / ".gitignore", (ROOT / "core/.gitignore").read_text(encoding="utf-8"))
        self.assertTrue(status_lines(run_preflight(project).stdout, "[logos]")[0].startswith("PASS"))
        subprocess.run(["git", "init", "-q"], cwd=project, check=True, timeout=30)
        self.assertTrue(status_lines(run_preflight(project).stdout, "[logos]")[0].startswith("PASS"))

    def test_radix_remotion_passes_engine_checks(self) -> None:
        project = self.make_dir()
        make_base_project(project, radix=True)
        write(
            project / "remotion.config.ts",
            'Config.setColorSpace("bt709");\nConfig.setChromiumOpenGlRenderer("angle");\nConfig.setConcurrency(1);\n',
        )
        write(
            project / "src" / "Walkthrough.tsx",
            "export const engineFor = (allowSoftwareGpu?: boolean) => getEngine({ onGpu: ({ software }) => { if (software && !allowSoftwareGpu) throw new Error(); } });\n",
        )
        res = run_preflight(project)
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertTrue(any(line.startswith("PASS") for line in status_lines(res.stdout, "[rm-gpu]")))
        self.assertTrue(any(line.startswith("PASS") for line in status_lines(res.stdout, "[rm-sort]")))

    def test_spark_remotion_keeps_onwebgl_and_sortgaveup_checks(self) -> None:
        project = self.make_dir()
        make_base_project(project, radix=False)
        write(
            project / "remotion.config.ts",
            'Config.setColorSpace("bt709");\nConfig.setChromiumOpenGlRenderer("angle");\nConfig.setConcurrency(1);\n',
        )
        write(project / "src" / "Walkthrough.tsx", "export const Walkthrough = () => null;\n")
        fail_res = run_preflight(project)
        self.assertEqual(fail_res.returncode, 1, fail_res.stdout)
        self.assertTrue(any(line.startswith("FAIL") for line in status_lines(fail_res.stdout, "[rm-gpu]")))
        self.assertTrue(any(line.startswith("FAIL") for line in status_lines(fail_res.stdout, "[rm-sort]")))

        write(
            project / "src" / "Walkthrough.tsx",
            "const f = (allowSoftwareGpu: boolean) => ({ onWebGl: () => allowSoftwareGpu, check: (e: any) => e.sortGaveUp });\n",
        )
        ok_res = run_preflight(project)
        self.assertEqual(ok_res.returncode, 0, ok_res.stdout + ok_res.stderr)
        self.assertTrue(any(line.startswith("PASS") for line in status_lines(ok_res.stdout, "[rm-gpu]")))
        self.assertTrue(any(line.startswith("PASS") for line in status_lines(ok_res.stdout, "[rm-sort]")))

    def test_radix_hyperframes_checks_timers_and_reads_gpu_log(self) -> None:
        project = self.make_dir()
        make_base_project(project, radix=True)
        write(project / "package.json", json.dumps({"dependencies": {"hyperframes": "0.9.41"}}))
        write(project / "scripts" / "hf-build.mts", "// build\n")
        write(
            project / "tools" / "hf_render.py",
            'cmd = ["hyperframes", "render", "--browser-gpu"]\n'
            'env = {"HYPERFRAMES_NO_TELEMETRY": "1"}\n'
            'bsf = "h264_metadata"\n',
        )
        write(
            project / "src" / "hf" / "app.ts",
            "const e = getEngine({ onGpu: ({ software }) => { if (software && !cfg.allowSoftwareGpu) fail(); } });\n",
        )
        write(
            project / "tools" / "out" / "hf_render.log",
            "[splat] gpu: webgpu, software=false, adapter=NVIDIA RTX 4090\n",
        )
        res = run_preflight(project)
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertTrue(any(line.startswith("WARN") for line in status_lines(res.stdout, "[hf-timers]")))
        self.assertTrue(any("hardware GPU" in line and line.startswith("PASS") for line in status_lines(res.stdout, "[hf-gpu]")))

        with open(project / "src" / "hf" / "app.ts", "a", encoding="utf-8") as f:
            f.write("window.setTimeout = VT.originalSetTimeout;\n")
        res = run_preflight(project)
        self.assertTrue(any(line.startswith("PASS") for line in status_lines(res.stdout, "[hf-timers]")))

        # A software GPU log line must still fail [hf-gpu].
        write(
            project / "tools" / "out" / "hf_render.log",
            "[splat] gpu: webgl2, software=true, adapter=Google SwiftShader\n",
        )
        soft_res = run_preflight(project)
        self.assertEqual(soft_res.returncode, 1, soft_res.stdout)
        self.assertTrue(any("software renderer" in line and line.startswith("FAIL") for line in status_lines(soft_res.stdout, "[hf-gpu]")))

    def test_spark_hyperframes_keeps_timer_and_gl_log_checks(self) -> None:
        project = self.make_dir()
        make_base_project(project, radix=False)
        write(project / "package.json", json.dumps({"dependencies": {"hyperframes": "0.9.41"}}))
        write(project / "scripts" / "hf-build.mts", "// build\n")
        write(
            project / "tools" / "hf_render.py",
            'cmd = ["hyperframes", "render", "--browser-gpu"]\n'
            'env = {"HYPERFRAMES_NO_TELEMETRY": "1"}\n'
            'bsf = "h264_metadata"\n',
        )
        write(project / "src" / "hf" / "app.ts", "const cfg = { allowSoftwareGpu: false };\n")
        fail_res = run_preflight(project)
        self.assertEqual(fail_res.returncode, 1, fail_res.stdout)
        self.assertTrue(any(line.startswith("FAIL") for line in status_lines(fail_res.stdout, "[hf-timers]")))

        write(
            project / "src" / "hf" / "app.ts",
            "const originalSetTimeout = 1; const lastSortTime = 0; const allowSoftwareGpu = false;\n",
        )
        write(project / "tools" / "out" / "hf_render.log", "[splat] gl renderer: ANGLE (NVIDIA)\n")
        ok_res = run_preflight(project)
        self.assertEqual(ok_res.returncode, 0, ok_res.stdout + ok_res.stderr)
        self.assertTrue(any(line.startswith("PASS") for line in status_lines(ok_res.stdout, "[hf-timers]")))
        self.assertTrue(any("hardware GPU" in line and line.startswith("PASS") for line in status_lines(ok_res.stdout, "[hf-gpu]")))


if __name__ == "__main__":
    unittest.main()
