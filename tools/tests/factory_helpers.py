"""A real, small HyperFrames project for the factory tests: the starter with a synthetic scan. No render, no download."""
import contextlib
import io
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "factory"))
import freeze  # noqa: E402  (store.py puts tools/ on the path)
import scans  # noqa: E402
import shots  # noqa: E402
import deps  # noqa: E402
import new_scan  # noqa: E402

THREE = ROOT / "review/node_modules/three"
NAMES = ("x", "y", "z", "f_dc_0", "f_dc_1", "f_dc_2", "opacity", "scale_0", "scale_1", "scale_2",
         "rot_0", "rot_1", "rot_2", "rot_3")
NIGHT = {"format": "splat-walkthrough-look", "version": 1, "id": "night", "name": "Night", "view": 4,
         "effects": [{"kind": "night", "fall": 1, "stars": {"count": 20}}]}
SNOW = {"format": "splat-walkthrough-look", "version": 1, "id": "snow", "name": "Snow", "view": 4,
        "effects": [{"kind": "snow", "grow": 2}]}


def write_ply(path, seed=0):
    rows = [(x, 0.0, z + seed, 0, 0, 0, 3, -3, -3, -3, 1, 0, 0, 0) for x in range(8) for z in range(8)]
    head = f"ply\nformat binary_little_endian 1.0\nelement vertex {len(rows)}\n" + "".join(
        f"property float {n}\n" for n in NAMES) + "end_header\n"
    path.write_bytes(head.encode() + b"".join(struct.pack("<14f", *row) for row in rows))


def snapshot(folder):
    """Every file with its size and time. Links are listed, not entered."""
    out = {}
    for path, dirs, files in os.walk(folder):
        dirs[:] = [d for d in dirs if d != "node_modules"]
        for name in files:
            stat = (Path(path) / name).stat()
            out[str(Path(path) / name)] = (stat.st_size, stat.st_mtime_ns)
    return out


@unittest.skipUnless(THREE.is_dir(), "install review's dependencies to run the factory's project tests")
class FactoryCase(unittest.TestCase):
    """One prepared folder per class: a film, an approved shot of it and the listed scan. Each test gets a new home."""
    shape = "9:16"

    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.base = Path(temp.name).resolve()
        env = mock.patch.dict(os.environ, SPLAT_ENGINES=str(cls.base / "engines"))
        env.start()
        cls.addClassCleanup(env.stop)
        write_ply(cls.base / "scan.ply")
        with contextlib.redirect_stdout(io.StringIO()):
            new_scan.main(["--name", "film", "--engine", "hyperframes", "--shape", cls.shape,
                           "--ply", str(cls.base / "scan.ply")])
        cls.source = cls.base / "film"
        install = deps.install_folder(cls.source, deps.store_path())
        (install / "node_modules").mkdir(parents=True)
        deps.make_link(THREE, install / "node_modules/three")
        for name in (deps.OWNER, deps.MARKER):
            (install / name).write_text('{"bytes": 0}', encoding="utf-8")
        deps.install(cls.source, say=lambda *_: None)
        cls.track = json.loads(shots.export_track(cls.source))
        cls.focus(cls.source, cls.track)
        cls.track = json.loads(shots.export_track(cls.source, "--require-autofocus"))

    @staticmethod
    def focus(project, track):
        frames = track["frameCount"]
        (project / "src/generated/afdepth.json").write_text(json.dumps(
            {"fps": 30, "frames": frames, "checksum": track["checksum"], "depth": [3.0] * frames}), encoding="utf-8")

    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=self.base)
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name).resolve()
        self.home = self.folder / "home"
        env = mock.patch.dict(os.environ, SPLAT_FACTORY=str(self.home))
        env.start()
        self.addCleanup(env.stop)

    def film(self):
        """This test's own copy of the film, with its scan linked and its engine installed."""
        project = self.folder / "film"
        shutil.copytree(self.source, project, ignore=shutil.ignore_patterns("node_modules", "scene.ply"))
        os.link(self.source / "public/scene.ply", project / "public/scene.ply")
        deps.install(project, say=lambda *_: None)
        return project

    def add(self, project=None, **changes):
        said = []
        options = dict(scan="queensboro", shot="crossing", beat=2.5, cover=7, people="clear", say=said.append) | changes
        folder, data = shots.add(self.home, project or self.source, **options)
        return folder, data, said

    def ready(self, **changes):
        """The scan listed, and a shot approved in this class's shape."""
        scans.allow(self.home, self.source, "queensboro", "Queensboro Plaza", "post it")
        folder, _, _ = self.add(**changes)
        shots.approve(self.home, f"queensboro/crossing/{folder.name}", "yes, that move")
        return folder


def factory(*args, timeout=120, **env):
    return subprocess.run([sys.executable, "-I", str(ROOT / "factory/factory.py"), *map(str, args)], capture_output=True,
                          encoding="utf-8", errors="replace", timeout=timeout, env=dict(os.environ, **env), cwd=ROOT)
