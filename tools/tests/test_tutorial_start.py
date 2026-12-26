"""The tutorial's start command makes the project tools/new_scan.py would, so a tutorial film can become a video."""
import contextlib
import io
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools"))
import deps  # noqa: E402
import new_scan  # noqa: E402

NAME = "queensboro-tutorial"
# What the tutorial writes itself. Everything else must be byte for byte what new_scan.py writes.
OWN = {"README.md", "STATE.md", ".forked_from", "src/blocking.ts", "src/scene.json"}
FIELDS = "x y z f_dc_0 f_dc_1 f_dc_2 opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3".split()
PLY = ("ply\nformat binary_little_endian 1.0\nelement vertex 2\n" + "".join(f"property float {n}\n" for n in FIELDS)
       + "end_header\n").encode() + bytes(2 * 4 * len(FIELDS))
MAKE = """
import { pathToFileURL } from "node:url";
const [lib, scan, folder] = process.argv.slice(1);
const { makeProject } = await import(pathToFileURL(lib).href);
console.log(makeProject({ scan, folder }));
"""


def contents(project):
    files, folders = {}, set()
    for folder, dirs, names in os.walk(project):
        dirs[:] = [d for d in dirs if d != "node_modules"]
        relative = Path(folder).relative_to(project)
        folders.add(relative.as_posix())
        for name in names:
            files[(relative / name).as_posix()] = (Path(folder) / name).read_bytes()
    return files, folders


class TutorialStartTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name).resolve()  # the long form of a short Windows name (RUNNER~1)
        self.scan = self.folder / "scan.ply"
        self.scan.write_bytes(PLY)
        (self.folder / "tutorial").mkdir()
        result = subprocess.run(
            ["node", "--input-type=module", "-e", MAKE, str(ROOT / "tutorial/lib/project.mts"), str(self.scan),
             str(self.folder / "tutorial")], capture_output=True, text=True, encoding="utf-8", timeout=60)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.project = self.folder / "tutorial" / NAME

    def test_it_holds_the_files_new_scan_writes(self):
        (self.folder / "scan").mkdir()
        with contextlib.redirect_stdout(io.StringIO()):
            new_scan.main(["--name", NAME, "--ply", str(self.scan), "--parent", str(self.folder / "scan"),
                           "--engine", "remotion"])
        files, folders = contents(self.project)
        expected, expected_folders = contents(self.folder / "scan" / NAME)
        self.assertEqual(sorted(files), sorted(expected))
        self.assertEqual(folders, expected_folders)
        self.assertEqual([f for f in files if f not in OWN and files[f] != expected[f]], [])
        self.assertEqual(files[".forked_from"].splitlines()[0], expected[".forked_from"].splitlines()[0])

    def test_the_engine_install_replaces_the_one_linked_package(self):
        link = self.project / "node_modules" / "three"
        self.assertTrue(deps.is_link(link))
        self.assertEqual(deps.own_packages(self.project), [])
        target = deps.link_target(link)

        def npm(folder, say=print):
            for name in ("remotion", "three"):
                package = Path(folder) / "node_modules" / name
                package.mkdir(parents=True)
                (package / "index.js").write_text(name, encoding="utf-8")

        result = deps.install(self.project, self.folder / "store", npm=npm, browser=lambda *_a, **_k: None,
                              say=lambda *_a: None)
        self.assertEqual(result, "linked")
        self.assertEqual((link / "index.js").read_text(encoding="utf-8"), "three")
        self.assertTrue(deps.is_link(self.project / "node_modules" / "remotion"))
        self.assertNotEqual(str(deps.link_target(link)), str(target))


if __name__ == "__main__":
    unittest.main()
