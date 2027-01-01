import faulthandler
import io
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import types
import unittest
from contextlib import redirect_stdout
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

import numpy as np
from PIL import Image


TOOLS = Path(__file__).resolve().parents[2] / "core/tools"
sys.path.insert(0, str(TOOLS))


def tile(label, frame, gfx=True, **fields):
    return dict(label=label, frame=frame, gfx=gfx, **fields)


class Engine:
    """Stands in for render_process.start: runs the fake renderer at once and exits 0."""
    pid = 0

    def __init__(self, renderer, cmd, **kwargs):
        if renderer:
            renderer(cmd, **kwargs)

    def wait(self, timeout=None):
        return 0


# A hung engine: it starts two sleeping children, the second in a process group of its own as
# Puppeteer starts the browser, writes their PIDs to argv[1], then sleeps.
HUNG_ENGINE = """
import os, subprocess, sys, time
sleep = [sys.executable, "-c", "import time; time.sleep(60)"]
own = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if os.name == "nt" else {"start_new_session": True}
children = [subprocess.Popen(sleep), subprocess.Popen(sleep, **own)]
with open(sys.argv[1] + ".tmp", "w") as f:
    f.write(" ".join(str(pid) for pid in [os.getpid()] + [child.pid for child in children]))
os.replace(sys.argv[1] + ".tmp", sys.argv[1])
print("engine started", flush=True)
time.sleep(60)
"""


def alive(pid):
    if os.name == "nt":
        import ctypes
        from ctypes import wintypes
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.OpenProcess.restype = wintypes.HANDLE
        kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        handle = kernel.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not handle:
            return False
        code = wintypes.DWORD()
        kernel.GetExitCodeProcess(handle, ctypes.byref(code))
        kernel.CloseHandle(handle)
        return code.value == 259  # STILL_ACTIVE
    state = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True).stdout.strip()
    return bool(state) and not state.startswith("Z")


def kill(pid):
    if os.name == "nt":
        subprocess.run(["taskkill", "/F", "/PID", str(pid)], capture_output=True)
    else:
        try:
            os.kill(pid, signal.SIGKILL)
        except OSError:
            pass


class GfxStillsTests(unittest.TestCase):
    def setUp(self):
        faulthandler.dump_traceback_later(30, exit=True)
        self.addCleanup(faulthandler.cancel_dump_traceback_later)
        import gfxstills
        self.tool = gfxstills
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.out = "tools/out/gfx/sheet.jpg"
        self.marker = self.root / "tools/out/gfx/light-checked.json"
        self.enterContext(patch.object(self.tool.ff, "ROOT", str(self.root)))
        self.calls = []
        self.pc_frames = []

    def run_tool(self, engine, tiles, *options, renderer=None):
        (self.root / "package.json").write_text(json.dumps({"dependencies": {engine: "1"}}))
        stream = io.StringIO()
        engine = lambda cmd, **kwargs: Engine(renderer, cmd, **kwargs)
        with redirect_stdout(stream), patch.object(self.tool.render_process, "start", side_effect=engine) as run:
            self.tool.main(["--tiles", json.dumps(tiles), "--out", self.out, *options])
            self.calls = run.call_args_list
        return stream.getvalue().splitlines()

    def test_expect_only_prints_expected_time_and_renders_nothing(self):
        tiles = [tile("one", 8), tile("same image", 8), tile("two", 3), tile("off", 8, False)]
        for engine, seconds in (("hyperframes", 42), ("remotion", 69), ("playcanvas", 60)):
            with self.subTest(engine=engine):
                self.assertEqual(self.run_tool(engine, tiles, "--expect-only"), [f"expected {seconds} s"])
                self.assertFalse(self.calls)
                self.assertFalse((self.root / "tools/out").exists())

    def test_isolated_cli_uses_the_copied_project(self):
        project_tools = self.root / "project/tools"
        project_tools.mkdir(parents=True)
        for name in ("gfxstills.py", "ff.py", "render_process.py"):
            shutil.copy2(TOOLS / name, project_tools)
        (project_tools.parent / "package.json").write_text('{"dependencies":{"remotion":"1"}}')
        result = subprocess.run([sys.executable, "-I", project_tools / "gfxstills.py", "--tiles",
                                 json.dumps([tile("Entry", 9)]), "--out", self.out, "--expect-only"],
                                cwd=self.root, check=True, capture_output=True, text=True, timeout=10)
        self.assertEqual(result.stdout.splitlines(), ["expected 33 s"])
        self.assertFalse((project_tools / "out").exists())

    def test_one_project_light_pair_and_engine_timeout(self):
        tiles = [tile("on", f, gfx, check="light") for f in (1, 2) for gfx in (True, False)]
        with self.assertRaisesRegex(ValueError, "one light pair"):
            self.tool.check_pairs(tiles)
        class Hung:
            def wait(self, timeout=None):
                self.timeout = timeout
                raise subprocess.TimeoutExpired("renderer", timeout)

        hung = Hung()
        with patch.object(self.tool.render_process, "start", return_value=hung), patch.object(self.tool, "stop_tree") as stop:
            with self.assertRaisesRegex(ValueError, "15 minutes"):
                self.tool.run(["renderer"], self.root, self.root / "engine.log")
        self.assertEqual(hung.timeout, 900)
        stop.assert_called_once_with(hung)

    def test_engine_timeout_stops_the_engine_and_what_it_started(self):
        script, pids = self.root / "engine.py", self.root / "pids.txt"
        script.write_text(HUNG_ENGINE)
        started = []
        self.addCleanup(lambda: [kill(pid) for pid in started if alive(pid)])
        began = time.monotonic()
        with self.assertRaisesRegex(ValueError, r"exceeded the engine timeout of 4 s\nengine started"):
            try:
                self.tool.run([sys.executable, "-I", str(script), str(pids)], self.root, self.root / "engine.log",
                              timeout=4)
            finally:
                if pids.exists():
                    started.extend(int(pid) for pid in pids.read_text().split())
        # A wait on a pipe would last as long as the sleeping children (60 s).
        self.assertLess(time.monotonic() - began, 20)
        self.assertEqual(len(started), 3, "the engine did not start its children in time")
        deadline = time.monotonic() + 5
        while any(map(alive, started)) and time.monotonic() < deadline:
            time.sleep(0.1)
        self.assertEqual([pid for pid in started if alive(pid)], [])

    @unittest.skipUnless(os.name == "nt", "Windows render job cleanup")
    def test_engine_failure_closes_the_log_and_ends_its_children(self):
        script, pids, log = self.root / "engine.py", self.root / "pids", self.root / "engine.log"
        script.write_text(HUNG_ENGINE.rsplit("time.sleep(60)", 1)[0] + "sys.exit(7)\n")
        with self.assertRaisesRegex(ValueError, "exited 7\nengine started"):
            self.tool.run([sys.executable, "-I", str(script), str(pids)], self.root, log, timeout=10)
        started = [int(pid) for pid in pids.read_text().split()]
        self.addCleanup(lambda: [kill(pid) for pid in started if alive(pid)])
        self.assertEqual(len(started), 3)
        self.assertFalse(any(map(alive, started)))
        log.unlink()

    def test_sheet_lays_out_labeled_tiles_from_images(self):
        images = {}
        for f, color in enumerate(("red", "blue")):
            path = self.root / f"{f}.png"
            Image.new("RGB", (160, 90), color).save(path)
            images[f, (True, None)] = path
        sheet = self.root / "sheet.jpg"
        tiles = [tile("East platform", 0), tile("Exit", 1)]
        self.tool.write_sheet(tiles, images, sheet)
        with Image.open(sheet) as im:
            self.assertEqual(im.format, "JPEG")
            self.assertEqual(im.width, 1600)
            self.assertGreater(im.getpixel((400, im.height // 2))[0], 240)
            self.assertGreater(im.getpixel((1200, im.height // 2))[2], 240)
            first_band = np.asarray(im)[:, :800].min(axis=2) > 180
            second_band = np.asarray(im)[:, 800:].min(axis=2) > 180
            self.assertGreater(second_band.sum(), 10)
            self.assertGreater(first_band.sum(), second_band.sum())

    def test_changed_pixels_counts_a_difference_over_003(self):
        a, b = self.root / "a.png", self.root / "b.png"
        # Last pixel differs by exactly 0.03 in Rec. 709 luma.
        pixels = [(0, 0, 0), (7, 7, 7), (8, 8, 8), (0, 0, 100), (0, 12, 0), (8, 17, 0)]
        im = Image.new("RGB", (6, 1))
        im.putdata(pixels)
        im.save(a)
        off = Image.new("RGB", im.size)
        off.putpixel((5, 0), (0, 0, 86))
        off.save(b)
        self.assertEqual(self.tool.changed_pixels(a, b), 2)
        self.assertEqual(self.tool.changed_pixels(b, a, [0, 0, 960, 1080]), 1)

    def test_triangle_in_portrait_frame_excludes_two_other_pieces(self):
        a, b = self.root / "on.png", self.root / "off.png"
        on = Image.new("RGB", (4, 8), "white")
        on.putpixel((1, 1), (7, 7, 7))
        on.save(a)
        Image.new("RGB", on.size).save(b)
        poly = [[0, 0], [1920, 0], [0, 1080]]
        exclude = [[0, 0, 480, 1080], [480, 0, 1920, 135]]
        self.assertEqual(self.tool.changed_pixels(a, b, poly=poly), 15)
        self.assertEqual(self.tool.changed_pixels(a, b, poly=poly[::-1], exclude=exclude), 5)
        self.assertEqual(self.tool.changed_pixels(a, b, poly=[]), 0)

    def pc_png(self, cmd, **kwargs):
        self.assertEqual(Path(kwargs["cwd"]), self.root)
        if cmd[:2] == ["node", "scripts/export-track.mts"]:
            Path(cmd[cmd.index("--out") + 1]).write_text(json.dumps({"fps": 30, "frameCount": 32,
                "frames": [{"frame": f, "focus": f / 2} for f in range(32)]}))
            return
        self.assertEqual(cmd[:3], [sys.executable, "-I", "tools/pc_render.py"])
        self.assertIn("--png", cmd)
        if "--track" in cmd:
            track = json.loads(Path(cmd[cmd.index("--track") + 1]).read_bytes())
            frames = [f["frame"] for f in track["frames"]]
        else:
            start, end = cmd[cmd.index("--frames") + 1].split("-")
            self.assertEqual(start, end)
            frames = [int(start)]
        self.pc_frames.extend(frames)
        folder = Path(cmd[cmd.index("--out") + 1])
        folder.mkdir(parents=True, exist_ok=True)
        color = "black" if "noGfx=true" in cmd else "white"
        for i, frame in enumerate(frames):
            Image.new("RGB", (192, 108), color).save(folder / f"f{frames[0] + i:05}.png")

    def test_playcanvas_sparse_frames_export_once_and_batch_per_state(self):
        groups = {(True, None): [11, 3, 17], (False, None): [3, 17]}
        track = {"fps": 30, "frameCount": 3, "frames": [{"frame": f, "focus": f / 2} for f in (3, 11, 17)]}
        selected = []

        def render(cmd, root, log):
            dest = Path(cmd[cmd.index("--out") + 1])
            if cmd[:2] == ["node", "scripts/export-track.mts"]:
                dest.write_text(json.dumps(track))
                return
            data = json.loads(Path(cmd[cmd.index("--track") + 1]).read_bytes())
            selected.append(data)
            dest.mkdir()
            for i, f in enumerate(data["frames"]):
                Image.new("RGB", (16, 9), (f["frame"], 0, 0)).save(dest / f"f{data['frames'][0]['frame'] + i:05}.png")

        with patch.object(self.tool, "run", side_effect=render) as run:
            images = self.tool.render_images(self.root, "playcanvas", groups, self.root)
        self.assertEqual(run.call_count, 3)  # one export + two browsers, rather than five browsers
        self.assertEqual([[f["frame"] for f in d["frames"]] for d in selected], [[11, 3, 17], [3, 17]])
        for (frame, _), path in images.items():
            with Image.open(path) as im:
                self.assertEqual(im.getpixel((0, 0))[0], frame)

    def test_light_checked_is_written_for_a_light_pair(self):
        tiles = [tile("light off", 17, False, check="light"), tile("light on", 17, check="light")]
        lines = self.run_tool("playcanvas", tiles, renderer=self.pc_png)
        self.assertEqual(lines, ["expected 40 s", f"sheet {self.out} (2 tiles)", "changed light on 20736 px"])
        self.assertTrue((self.root / self.out).is_file())
        marker = json.loads(self.marker.read_bytes())
        self.assertEqual(marker["frame"], 17)
        self.assertIsNotNone(datetime.fromisoformat(marker["at"]).tzinfo)

    def test_light_pair_that_changes_nothing_warns_and_leaves_light_unchecked(self):
        # The piece out of view in that frame: the project's one light check must not be spent on it.
        def same(cmd, **kwargs):
            folder = Path(cmd[cmd.index("--out") + 1])
            folder.mkdir(parents=True, exist_ok=True)
            start = cmd[cmd.index("--frames") + 1].split("-")[0]
            Image.new("RGB", (192, 108), "gray").save(folder / f"f{int(start):05}.png")

        tiles = [tile("light on", 21, check="light"), tile("light off", 21, False, check="light")]
        lines = self.run_tool("playcanvas", tiles, renderer=same)
        self.assertEqual(lines, ["expected 40 s", f"sheet {self.out} (2 tiles)", "changed light on 0 px",
                                 "warning: light not checked: the pair changed 0 px at frame 21; the next run checks it again"])
        self.assertTrue((self.root / self.out).is_file())
        self.assertFalse(self.marker.exists())

    def test_tiles_file_is_read_from_the_project(self):
        tiles_file = self.root / "tools/out/gfx/tiles.json"
        tiles_file.parent.mkdir(parents=True)
        tiles_file.write_text(json.dumps([tile("Entry", 9), tile("Exit", 3)]), encoding="utf-8")
        (self.root / "package.json").write_text(json.dumps({"dependencies": {"remotion": "1"}}))
        stream = io.StringIO()
        with redirect_stdout(stream):
            self.tool.main(["--tiles-file", "tools/out/gfx/tiles.json", "--out", self.out, "--expect-only"])
        self.assertEqual(stream.getvalue().splitlines(), ["expected 36 s"])
        with self.assertRaisesRegex(SystemExit, "1"), patch("sys.stderr", new_callable=io.StringIO) as errors:
            self.tool.main(["--tiles-file", "tools/out/gfx/none.json", "--out", self.out, "--expect-only"])
        self.assertIn("gfxstills: ", errors.getvalue())
        with self.assertRaises(SystemExit), patch("sys.stderr", new_callable=io.StringIO):
            self.tool.main(["--tiles", "[]", "--tiles-file", "tools/out/gfx/tiles.json", "--out", self.out])

    def test_missing_off_png_preserves_previous_sheet_and_leaves_light_unchecked(self):
        def missing_off(cmd, **kwargs):
            if "noGfx=true" not in cmd:
                self.pc_png(cmd, **kwargs)

        out = self.root / self.out
        out.parent.mkdir(parents=True)
        out.write_bytes(b"previous sheet")
        tiles = [tile("light on", 0, check="light"), tile("light off", 0, False, check="light")]
        with self.assertRaisesRegex(SystemExit, "1"), patch("sys.stderr", new_callable=io.StringIO) as errors:
            self.run_tool("playcanvas", tiles, renderer=missing_off)
        self.assertIn("expected 1 PNGs, got 0", errors.getvalue())
        self.assertEqual(out.read_bytes(), b"previous sheet")
        self.assertFalse(self.marker.exists())

    def test_pairs_use_check_piece_and_box_and_share_rendered_frames(self):
        tiles = [tile("uncounted", 7), tile("other", 7, False)]
        for check, piece, box in (("ground", "lane", [0, 0, 10, 10]), ("ground", "path", [0, 0, 500, 100]),
                                  ("selflit", "arrow", [0, 0, 10, 10])):
            for gfx in (False, True):
                label = piece + (" done" if gfx else " off")
                mask = {}
                if check == "ground":
                    x0, y0, x1, y1 = box
                    mask = {"poly": [[x0,y0], [x1,y0], [x1,y1], [x0,y1]], "exclude": []}
                tiles.append(tile(label, 7, gfx, check=check, piece=piece, box=box, **mask))
        lines = self.run_tool("playcanvas", tiles, renderer=self.pc_png)
        self.assertEqual(len(self.calls), 3)
        self.assertEqual(lines, ["expected 60 s", f"sheet {self.out} (8 tiles)", "changed lane done 1 px",
                                 "warning: lane may not read (1 px changed)", "changed path done 500 px",
                                 "changed arrow done 0 px"])
        self.assertFalse(self.marker.exists())

    def test_hyperframes_subset_track_keeps_only_chosen_frames(self):
        track = {"fps": 30, "frameCount": 3, "frames": [{"frame": f, "focus": f / 2} for f in (3, 5, 11)]}
        subsets = []

        def fake_run(cmd, **kwargs):
            dest = Path(cmd[cmd.index("--out") + 1])
            if cmd[:2] == ["node", "scripts/export-track.mts"]:
                dest.write_text(json.dumps(track))
                return
            self.assertIn("tools/hf_render.py", cmd)
            self.assertIn("--png", cmd)
            self.assertEqual(cmd[cmd.index("--mode") + 1], "final")
            data = json.loads(Path(cmd[cmd.index("--track") + 1]).read_bytes())
            subsets.append((data, "noGfx=true" in cmd))
            dest.mkdir(exist_ok=True)
            for i, entry in enumerate(data["frames"]):
                color = "red" if entry["frame"] == 11 else "blue"
                Image.new("RGB", (16, 9), color).save(dest / f"frame{i + 9}.png")

        tiles = [tile("one", 11), tile("two", 3), tile("off", 3, False)]
        self.run_tool("hyperframes", tiles, renderer=fake_run)
        self.assertEqual(len(self.calls), 3)
        for (data, off), indices in zip(subsets, ([2, 0], [0]), strict=True):
            self.assertEqual(data, {**track, "frames": [track["frames"][i] for i in indices],
                                    "frameCount": len(indices)})
            self.assertEqual(off, len(indices) == 1)
        with Image.open(self.root / self.out) as sheet:
            self.assertGreater(sheet.getpixel((50, 50))[0], 240)
            self.assertGreater(sheet.getpixel((600, 50))[2], 240)

    def test_selflit_pairs_at_one_frame_render_each_named_lamp_separately(self):
        props = self.root / "tools/props_noaudio.json"
        props.parent.mkdir()
        props.write_text("{}")
        names = ["wall, west", "display"]
        tiles = [tile(name, 7, on, piece=name, check="selflit") for name in names for on in (True, False)]
        tiles.extend(tile("all graphics", 7, on, check="light") for on in (True, False))
        for engine in ("hyperframes", "remotion"):
            modes = []

            def fake_run(cmd, **kwargs):
                if cmd[:2] == ["node", "scripts/export-track.mts"]:
                    Path(cmd[-1]).write_text(json.dumps({"frames": [{"frame": 7}]}))
                    return
                if engine == "hyperframes":
                    folder = Path(cmd[cmd.index("--out") + 1])
                    option = cmd[cmd.index("--debug-opts") + 1] if "--debug-opts" in cmd else ""
                    off = option == "noGfx=true"
                    muted = json.loads(option.split("=", 1)[1]) if option.startswith("unlitPiece=") else None
                else:
                    folder = Path(cmd[cmd.index("Walkthrough") + 1])
                    debug = json.loads(Path(next(x[8:] for x in cmd if x.startswith("--props="))).read_bytes())["debug"]
                    off, muted = debug["noGfx"], debug.get("unlitPiece")
                modes.append((off, muted))
                folder.mkdir()
                image = Image.new("RGB", (16, 9), "black" if off else "white")
                if muted:
                    image.putpixel((0, 0), (0, 0, 0))
                    if muted == "display":
                        image.putpixel((1, 0), (0, 0, 0))
                image.save(folder / "frame0.png")

            with self.subTest(engine=engine), patch.object(self.tool.ff, "node_cli", return_value=["node", "cli"]):
                lines = self.run_tool(engine, tiles, renderer=fake_run)
                self.assertCountEqual(modes, [(False, None), (False, names[0]), (False, names[1]), (True, None)])
                self.assertIn("changed wall, west 1 px", lines)
                self.assertIn("changed display 2 px", lines)
                self.assertIn("changed all graphics 144 px", lines)

    def test_remotion_shots_use_two_short_png_sequences(self):
        props_dir = self.root / "tools"
        props_dir.mkdir()
        (props_dir / "props_noaudio.json").write_text('{"mode":"final","withAudio":false}')
        groups = []

        def fake_run(cmd, **kwargs):
            self.assertIn("--sequence", cmd)
            self.assertIn("--image-format=png", cmd)
            props_path = next(arg[8:] for arg in cmd if str(arg).startswith("--props="))
            props = json.loads(Path(props_path).read_bytes())
            self.assertFalse(props["withAudio"])
            frames = [s["f"] for s in props["debug"]["shots"]]
            groups.append((frames, props["debug"].get("noGfx", False)))
            self.assertIn("--frames=0" if len(frames) == 1 else "--frames=0-1", cmd)
            folder = Path(cmd[cmd.index("Walkthrough") + 1])
            folder.mkdir(exist_ok=True)
            for i in range(len(frames)):
                Image.new("RGB", (16, 9)).save(folder / f"element-{i}.png")

        with patch.object(self.tool.ff, "node_cli", return_value=["node", "remotion-cli.js"]):
            self.run_tool("remotion", [tile("a", 92), tile("b", 11), tile("off", 11, False)], renderer=fake_run)
        self.assertEqual(groups, [([92, 11], False), ([11], True)])

    def test_over_twelve_drops_draws_before_checks(self):
        tiles = [tile("halfway", 4, role="draws"), tile("animating", 5, role="draws")]
        tiles.extend(tile(f"piece {i} done", i + 10) for i in range(10))
        tiles.extend([tile("light on", 17, check="light"), tile("light off", 17, False, check="light")])
        lines = self.run_tool("playcanvas", tiles, renderer=self.pc_png)
        self.assertIn(f"sheet {self.out} (12 tiles)", lines)
        self.assertCountEqual(self.pc_frames, [*range(10, 20), 17])
        self.assertTrue(self.marker.exists())

    def placement_run(self, content, *options, scan=None):
        """One done tile and its off state, with a placement file and a stand-in for the scan."""
        folder = self.root / "tools/out/gfx"
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "placement.json").write_text(content, encoding="utf-8")
        scene = types.ModuleType("scene")
        scene.world = scan or (lambda min_op: {k: np.zeros(0) for k in ("x", "h", "z", "op")} | {"col": np.zeros((0, 3))})
        (self.root / "tools/props_noaudio.json").write_text("{}")
        with patch.dict(sys.modules, scene=scene), patch.object(self.tool.ff, "node_cli", return_value=["node", "cli.js"]):
            lines = self.run_tool("remotion", [tile("done", 4), tile("off", 4, False)], *options, renderer=self.remotion_png)
        return lines, (folder / "sheet.jpg").read_bytes(), sorted(p.name for p in folder.glob("*.jpg"))

    @staticmethod
    def remotion_png(cmd, **kwargs):
        # cmd: ... "Walkthrough", <folder>, "--sequence", ...
        folder = Path(cmd[cmd.index("Walkthrough") + 1])
        folder.mkdir()
        Image.new("RGB", (480, 270), (120, 40, 40) if folder.name == "set-0" else (40, 40, 120)).save(folder / "0.png")

    PLACED = dict(name="sign", kind="sign", mode="hang", frame=4, dir=[0, 1, 0], facing=[0, 0, 1], lens=[0, 1, 4], gap=None,
                  points=[dict(label="rod", gap=None)], contacts=[dict(label="rod", at=[0, 2, 0], pixel=[960, 100])],
                  outline=[[[900, 100], [1000, 100]]], world=[[[0, 2, 0], [1, 2, 0]]])

    def test_placement_sheet_beside_an_unchanged_contact_sheet(self):
        data = json.dumps(dict(size=[1920, 1080], items=[self.PLACED]))
        plain, before, names = self.placement_run(data)
        self.assertEqual(names, ["sheet.jpg"])
        folder = self.root / "tools/out/gfx"
        for stale in ("placement.jpg", "placement-2.jpg", "placement-mine.jpg"):
            (folder / stale).write_bytes(b"old")
        lines, after, names = self.placement_run(data, "--placement", "tools/out/gfx/placement.json")
        self.assertEqual(after, before)
        self.assertEqual(names, ["placement-mine.jpg", "placement.jpg", "sheet.jpg"])
        self.assertEqual(lines, [*plain, "placement sheet tools/out/gfx/placement.jpg (1 piece)"])
        with Image.open(folder / "placement.jpg") as sheet:
            self.assertEqual(sheet.width, 1600)
            # The picture with graphics on, not the off state.
            self.assertGreater(sheet.getpixel((20, 200))[0], sheet.getpixel((20, 200))[2])

    def test_a_bad_placement_file_or_scan_leaves_the_contact_sheet(self):
        good = json.dumps(dict(size=[1920, 1080], items=[self.PLACED]))
        plain, before, _ = self.placement_run(good)

        def no_scan(min_op):
            sys.exit("no scan\nhere")
        for content, scan in (("{", None), ("[]", None), (json.dumps(dict(size=[0, 0], items=[self.PLACED])), None), (good, no_scan)):
            with self.subTest(content=content[:12], scan=scan):
                (self.root / "tools/out/gfx/placement.jpg").write_bytes(b"old")
                lines, after, names = self.placement_run(content, "--placement", "tools/out/gfx/placement.json", scan=scan)
                self.assertEqual((after, names), (before, ["sheet.jpg"]))
                self.assertEqual(lines[:-1], plain)
                self.assertRegex(lines[-1], "^placement sheet (not made|leaves out sign): ")
        self.assertEqual(lines[-1], "placement sheet not made: no scan here")

    def test_a_stop_signal_while_the_placement_sheet_is_made_still_stops(self):
        def stopped(min_op):
            sys.exit(143)
        with self.assertRaises(SystemExit) as caught:
            self.placement_run(json.dumps(dict(size=[1920, 1080], items=[self.PLACED])), "--placement",
                               "tools/out/gfx/placement.json", scan=stopped)
        self.assertEqual(caught.exception.code, 143)
