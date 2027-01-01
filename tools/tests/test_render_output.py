"""Run the launchers with a strict output pipe and a fake child. No engine or video tools run."""
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
LAUNCH = """
from pathlib import Path
import runpy, subprocess, sys

_, tools, encoding, status, script, *args = sys.argv
sys.stdout.reconfigure(encoding=encoding, errors="strict")
sys.path.insert(0, tools)
import ff, prio
ff.ROOT = str(Path.cwd())
def log_stage(cmd, stage, **kwargs):
    if stage == "hf-build":
        Path("builder.txt").write_text("\\n".join(map(str, cmd)), encoding="utf8")
ff.run = log_stage
ff.node_cli = lambda *args: ["fake"]

def failed(cmd, *, stdout, **kwargs):
    data = Path("child.log").read_bytes()
    if stdout == subprocess.PIPE:
        return subprocess.CompletedProcess(cmd, 37, data.decode("utf-8", "replace"))
    stdout.write(data)
    return subprocess.CompletedProcess(cmd, int(status))

prio.run = failed
sys.argv = [script, *args]
runpy.run_path(script, run_name="__main__")
"""


class RenderOutputTest(unittest.TestCase):
    def launch(self, script, data, *args, encoding="cp1252", status=37, refused=False):
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, "child.log").write_bytes(data)
            Path(folder, "track.json").write_text('{"frameCount": 1}', encoding="utf-8")
            result = subprocess.run([sys.executable, "-I", "-c", LAUNCH, ROOT / "core/tools", encoding, str(status),
                                     ROOT / "adapters" / script, *args], cwd=folder, capture_output=True, timeout=10)
            self.assertNotIn(b"Traceback", result.stderr, result.stderr)
            if script.endswith("hf_render.py"):
                if refused:
                    self.assertFalse(Path(folder, "builder.txt").exists())
                    return result
                result.builder = Path(folder, "builder.txt").read_text(encoding="utf8").splitlines()
                self.assertEqual(Path(folder, "tools/out/hf_render.log").read_bytes(), data)
            return result

    def test_slow_job_cleanup_after_success(self):
        code = """
import sys
from unittest.mock import Mock
sys.path.insert(0, sys.argv[1])
import render_process as r
r.kernel = Mock()
r.kernel.WaitForSingleObject.return_value = 258
job = Mock(returncode=0)
job._members.return_value = [1]
r._WindowsRender._drain(job)
job._close_job.assert_called_once()
"""
        result = subprocess.run([sys.executable, "-I", "-B", "-c", code, ROOT / "core/tools"],
                                capture_output=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(b"Warning", result.stderr)

    def test_hyperframes_scan_workers(self):
        args = ("hyperframes/tools/hf_render.py", b"dummy", "--track", "track.json", "--out", "movie.mp4")
        self.assertNotIn("--scan-workers", self.launch(*args).builder)
        for count in ("1", "4", "8"):
            stage = self.launch(*args, "--scan-workers", count).builder
            self.assertEqual(stage[stage.index("--scan-workers") + 1], count)
        for count in ("0", "9", "1.5"):
            self.assertIn(b"--scan-workers", self.launch(*args, "--scan-workers", count, refused=True).stderr)

    def test_hyperframes_failure(self):
        for encoding in ("cp1252", "ascii", "utf-8"):
            with self.subTest(encoding=encoding):
                data = b"too early\n" + b"frame\n" * 13 + "café \u2588".encode() + b"\xff\nbad frame\n"
                result = self.launch("hyperframes/tools/hf_render.py", data, "--track", "track.json",
                                     "--out", "movie.mp4", encoding=encoding)
                self.assertEqual(result.returncode, 37)
                self.assertIn(b"exit 37", result.stderr)
                lines = result.stdout.decode(encoding).splitlines()
                self.assertEqual(len(lines), 15)
                self.assertEqual(lines[0], "frame")
                self.assertEqual(lines[-1], "bad frame")
                if encoding == "utf-8":
                    self.assertEqual(lines[-2], "café \u2588\ufffd")
                elif encoding == "cp1252":
                    self.assertIn("café", lines[-2])

    def test_page_fatal_does_not_mask_child_exit(self):
        result = self.launch("hyperframes/tools/hf_render.py", b"[splat] FATAL lost context\nlast line\n",
                             "--track", "track.json", "--out", "movie.mp4")
        self.assertEqual(result.returncode, 37)
        self.assertIn(b"lost context", result.stderr)
        self.assertIn(b"last line", result.stdout)

    @unittest.skipUnless(sys.platform == "win32", "Windows preserves all 32 exit bits")
    def test_windows_crash_status(self):
        result = self.launch("hyperframes/tools/hf_render.py", b"access violation\n",
                             "--track", "track.json", "--out", "movie.mp4", status=3221225477)
        self.assertEqual(result.returncode, 3221225477, result.stderr)
        self.assertIn(b"exit 3221225477", result.stderr)
        self.assertIn(b"access violation", result.stdout)

    def test_cli_help_with_nonstandard_streams(self):
        script = """
import io, runpy, sys
_, tool, mode = sys.argv
sys.argv = [tool, "--help"]
if mode == "missing":
    sys.stdout = None
else:
    sys.stdout = io.StringIO()
    sys.stderr = None
runpy.run_path(tool, run_name="__main__")
"""
        for tool in ("deps.py", "setup.py", "preflight.py"):
            for mode in ("missing", "redirected"):
                with self.subTest(tool=tool, mode=mode):
                    result = subprocess.run([sys.executable, "-I", "-c", script, ROOT / "tools" / tool, mode],
                                            capture_output=True, timeout=10)
                    self.assertEqual(result.returncode, 0, result.stderr)

    def test_remotion_tail(self):
        result = self.launch("remotion/tools/youtube4k.py", "\u2588".encode() + b"\xff\nbad frame\n")
        self.assertIn(b"bad frame", result.stdout)
        self.assertIn(b"exit 37", result.stderr)
