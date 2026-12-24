import _thread
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "core/tools"))
FAKE = Path(__file__).with_name("fake-splat-transform.mjs")
NODE_DIR = str(Path(shutil.which("node")).parent)
FIELDS = "x y z opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3 f_dc_0 f_dc_1 f_dc_2".split()
HEADER = ("ply\nformat binary_little_endian 1.0\nelement vertex 2\n"
          + "".join(f"property float {p}\n" for p in FIELDS) + "end_header\n")
PLAIN = HEADER.encode() + bytes(112)


class ScanInTests(unittest.TestCase):
    def setUp(self):
        timer = threading.Timer(30, _thread.interrupt_main)
        timer.start()
        self.addCleanup(timer.join)
        self.addCleanup(timer.cancel)
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.log = self.folder / "calls"
        env = mock.patch.dict(os.environ, SPLAT_TRANSFORM_CLI=str(FAKE), FAKE_LOG=str(self.log), FAKE_MODE="",
                              PATH=NODE_DIR)
        env.start()
        self.addCleanup(env.stop)
        self.src = self.folder / "room.spz"
        self.src.write_bytes(b"scan")
        self.out = self.folder / "films"
        self.out.mkdir()
        self.messages = []
        import scanin
        self.scan = scanin

    def prepare(self):
        return self.scan.prepare(self.src, self.out, say=self.messages.append)

    def test_level_budgets_from_fake_info(self):
        self.src = self.src.rename(self.folder / "meta.lcc2")
        # Stop after choosing so these large counts never allocate real payloads.
        for gib, counts, choice in [
            (8, [31, 28, 18, 9], 2), (24, [31, 28, 18, 9], 1),
            (None, [31, 28, 18, 9], 3), (None, [15, 12], 1),
        ]:
            with self.subTest(gib=gib, counts=counts):
                self.messages.clear()
                os.environ["FAKE_COUNTS"] = json.dumps([n * 1_000_000 for n in counts])
                with mock.patch.object(self.scan, "_gpu_bytes", return_value=gib and gib * 2**30), \
                        mock.patch.object(self.scan.shutil, "disk_usage", return_value=mock.Mock(free=0)):
                    with self.assertRaisesRegex(self.scan.ScanError, "disk space"):
                        self.prepare()
                output = "\n".join(self.messages)
                for index, n in enumerate(counts):
                    self.assertIn(f"level {index}: {n},000,000 splats", output)
                    self.assertIn(f"{n * 1_000_000 * 4 * 62:,} bytes", output)
                self.assertIn(f"Using level {choice}", output)
                self.assertIn("--lod", output)
                if counts[-1] == 12:
                    self.assertIn("coarsest", output)

    def test_gpu_query_is_bounded_and_falls_back(self):
        with mock.patch.object(shutil, "which", return_value="nvidia-smi"), \
                mock.patch.object(subprocess, "run") as query:
            query.return_value = subprocess.CompletedProcess([], 0, "8192\n", "")
            self.assertEqual(self.scan._gpu_bytes(), 8 * 2**30)
            self.assertGreater(query.call_args.kwargs["timeout"], 0)
            query.side_effect = subprocess.TimeoutExpired("nvidia-smi", 1)
            self.assertIsNone(self.scan._gpu_bytes())

    def test_level_override_sky_and_reuse(self):
        self.src = self.src.rename(self.folder / "meta.lcc")
        os.environ["FAKE_MODE"] = "env"
        for level in (-1, 2):
            with self.assertRaisesRegex(self.scan.ScanError, "--lod"):
                self.scan.prepare(self.src, self.out, lod=level, say=self.messages.append)
        self.assertFalse(list(self.out.iterdir()))
        result = self.scan.prepare(self.src, self.out, lod=0, say=self.messages.append)
        self.assertEqual(result.lod, 0)
        self.assertIn("--lod 0", "\n".join(self.messages))
        self.assertEqual(result.sky, self.out / f"{self.folder.name}.from-lcc_sky.ply")
        self.assertEqual(self.scan.check_plain(result.sky), 2)
        export, = [a for a in map(json.loads, self.log.read_bytes().splitlines()) if "-g" in a]
        self.assertEqual(export[:-1], ["-g", "cpu", "--select-lod=1", str(self.src)])
        self.assertFalse(Path(export[-1]).parent.exists())
        self.log.unlink()
        self.assertEqual(self.prepare(), result)
        self.assertFalse(self.log.exists())
        second = self.scan.prepare(self.src, self.out, lod=1, say=self.messages.append)
        self.assertEqual(self.scan.check_plain(second.ply), 1)
        self.assertFalse(result.sky.samefile(second.sky))
        self.assertEqual(self.prepare(), result)

    def test_failed_environment_keeps_main_and_retries_sky_only(self):
        for mode, fmt, diagnostic in [
            ("fail-export", "lcc", "exit 8"),
            ("fail-sky", "lcc2", "exit 9"),
            ("warn-lcc", "lcc", "failed to load environment.bin"),
            ("warn-lcc2", "lcc2", "failed to load LCC2 environment chunk"),
        ]:
            with self.subTest(mode=mode):
                self.src = self.folder / mode / ("meta." + fmt)
                self.src.parent.mkdir()
                self.src.write_bytes(b"scan")
                self.messages.clear()
                os.environ["FAKE_MODE"] = mode
                result = self.prepare()
                self.assertIsNone(result.sky)
                self.assertEqual(self.scan.check_plain(result.ply), 2)
                self.assertIn("Warning", "\n".join(self.messages))
                self.assertIn(diagnostic, "\n".join(self.messages))
                if mode.startswith("fail-"):
                    self.assertIn("fake converter diagnostic", "\n".join(self.messages))
                record = Path(str(result.ply) + ".json")
                self.assertNotIn("sky", json.loads(record.read_bytes()))
                self.assertFalse(any(f.name.startswith(".") for f in self.out.iterdir()))
                linked = self.src.parent / "linked.ply"
                os.link(result.ply, linked)
                self.log.unlink()
                os.environ["FAKE_MODE"] = "env"
                retry = self.prepare()
                self.assertEqual(retry.ply, result.ply)
                self.assertTrue(retry.ply.samefile(linked))
                self.assertEqual(self.scan.check_plain(retry.sky), 2)
                calls = [json.loads(line) for line in self.log.read_bytes().splitlines()]
                self.assertEqual(calls[0][:3], ["-g", "cpu", "--select-lod=1"])
                self.assertEqual(len(calls), 3)
                self.log.unlink()
                self.assertEqual(self.prepare(), retry)
                self.assertFalse(self.log.exists())

    def test_no_environment_is_cached(self):
        self.src = self.src.rename(self.folder / "meta.lcc2")
        result = self.prepare()
        self.assertIsNone(result.sky)
        self.assertIsNone(json.loads(Path(str(result.ply) + ".json").read_bytes())["sky"])
        self.log.unlink()
        self.assertEqual(self.prepare(), result)
        self.assertFalse(self.log.exists())
        self.assertEqual(len(list(self.out.iterdir())), 2)

    def test_formats_and_unrecognized_input(self):
        for ext in ("spz", "sog", "ksplat", "splat", "lcc", "lcc2"):
            path = self.folder / ("scan." + ext.upper())
            path.write_bytes(b"example")
            self.assertEqual(self.scan.detect(path), ext)
        meta = self.folder / "meta.json"
        meta.write_bytes(b"{}")
        self.assertEqual(self.scan.detect(meta), "sog")
        for name in ("lod-meta.json", "scan.glb", "scan.ply"):
            path = self.folder / name
            path.write_bytes(b"broken")
            with self.assertRaisesRegex(self.scan.ScanError, "(?i)spz"):
                self.scan.detect(path)
            with self.assertRaisesRegex(self.scan.ScanError, "(?i)ply"):
                self.scan.check_plain(path)
        ply = self.folder / "scan.ply"
        ply.write_bytes(b"ply\nformat binary_little_endian 1.0\nelement chunk 1\nproperty float min_x\n"
                        b"element vertex 2\nproperty uint packed_position\nend_header\n")
        self.assertEqual(self.scan.detect(ply), "compressed-ply")
        self.src.write_bytes(PLAIN)
        self.assertEqual(self.scan.detect(self.src), "ply")
        self.assertEqual(self.scan.check_plain(self.src), 2)
        self.assertFalse(self.prepare().converted)
        self.src.write_bytes(b"ply\nformat ascii 1.0\nelement vertex 0\nend_header\n")
        self.assertEqual(self.prepare().format, "ascii-ply")
        self.assertIn("ASCII", " ".join(self.messages))
        self.assertFalse(self.log.exists())

    def test_nonplain_headers_explain_the_problem(self):
        for old, new, reason in [
            ("binary_little_endian", "binary_big_endian", "endian"),
            ("end_header\n", "end_header\r\n", "newline|LF"),
            ("float x", "double x", "double|4 bytes"),
            ("float y", "uchar y", "uchar|4 bytes"),
            ("opacity", "opacity_linear", "opacity"),
            ("end_header", "element face 1\nproperty list uchar int indices\nend_header", "face"),
            ("element vertex", "element point", "point|vertex"),
            *[(f"property float {p}\n", "", p) for p in FIELDS],
        ]:
            with self.subTest(change=(old, new)):
                self.src.write_bytes(HEADER.replace(old, new).encode() + bytes(112))
                self.assertEqual(self.scan.detect(self.src), "odd-ply")
                with self.assertRaisesRegex(self.scan.ScanError, reason):
                    self.scan.check_plain(self.src)

    def test_header_limit(self):
        prefix = b"ply\nformat binary_little_endian 1.0\ncomment "
        for tail in (b"", b"\nend_header\n"):
            self.src.write_bytes(prefix.ljust(65536, b"x") + tail)
            with self.assertRaisesRegex(self.scan.ScanError, "end_header"):
                self.scan.detect(self.src)

    def test_early_end_marker_and_linear_opacity_are_not_plain(self):
        for change in ("comment end_header\n", "property float opacity_linear\n"):
            self.src.write_bytes(HEADER.replace("end_header", change + "end_header").encode() + bytes(120))
            self.assertEqual(self.scan.detect(self.src), "odd-ply")

    def test_interrupted_conversion_cleans_partial_file(self):
        os.environ["FAKE_MODE"] = "hold"
        communicate = subprocess.Popen.communicate
        child = part = None

        def interrupt(process, *args, **kwargs):
            nonlocal child, part
            if "--ply-logit-opacity" not in process.args:
                return communicate(process, *args, timeout=10)
            child = process
            part = Path(process.args[-1])
            deadline = time.monotonic() + 10
            while not part.exists() or not part.stat().st_size:
                self.assertIsNone(child.poll(), "converter exited before interruption")
                self.assertLess(time.monotonic(), deadline)
                time.sleep(0.02)
            self.assertEqual(part.read_bytes(), str(child.pid).encode())
            self.assertIsNone(child.poll())
            raise KeyboardInterrupt

        try:
            with mock.patch.object(subprocess.Popen, "communicate", interrupt):
                with self.assertRaisesRegex(self.scan.ScanError, "Conversion interrupted") as error:
                    self.prepare()
            self.assertIn("fake converter diagnostic", str(error.exception))
            self.assertIsNotNone(child.poll())
            self.assertFalse(part.exists())
            self.assertEqual(list(self.out.iterdir()), [])
        finally:
            if child is not None and child.poll() is None:
                child.kill()
                child.wait(timeout=5)

    def test_cli_aliases_ambiguous_basenames(self):
        for name in ["room #2.splat", "scan#3.spz", "site#4.lcc2"] + ([] if os.name == "nt" else ["why?.sog"]):
            with self.subTest(name=name):
                self.src = self.src.rename(self.folder / name)
                result = self.prepare()
                calls = map(json.loads, self.log.read_text(encoding="utf-8").splitlines())
                info, convert = [args for args in calls if "-g" not in args][-2:]
                alias = Path(info[0])
                self.assertNotRegex(alias.name, r"[?#]")
                self.assertEqual(alias.suffix, self.src.suffix)
                if alias.suffix == ".lcc2":
                    self.assertEqual(alias.parent, self.src.parent)  # sibling data files
                self.assertEqual(convert[-2], str(alias))
                self.assertRegex(Path(convert[-1]).name, r"^\.scan\.part-[\da-f]+\.ply$")
                self.assertFalse(alias.exists())
                self.assertEqual(json.loads(Path(str(result.ply) + ".json").read_bytes())["file"], self.src.as_posix())

    def test_read_only_alias_preserves_source(self):
        self.src.write_bytes(HEADER.replace("opacity", "opacity_linear").encode() + bytes(112))
        self.addCleanup(self.src.chmod, stat.S_IREAD | stat.S_IWRITE)
        self.src.chmod(stat.S_IREAD)
        before = self.src.stat().st_mode
        with self.scan._input(self.src, self.out, "odd-ply") as alias:
            linked = alias.samefile(self.src)
            self.assertEqual(alias.read_bytes(), self.src.read_bytes())
        self.assertEqual(self.src.stat().st_mode, before)
        self.assertFalse(linked)
        with mock.patch.object(self.scan.shutil, "disk_usage", return_value=mock.Mock(free=0)):
            with self.assertRaisesRegex(self.scan.ScanError, "disk space"):
                self.prepare()
        self.assertFalse(self.log.exists())

    @unittest.skipUnless(os.name == "nt", "Windows folds path case")
    def test_reuse_ignores_windows_path_case(self):
        first = self.prepare()
        self.log.unlink()
        self.src = Path(str(self.src).swapcase())
        self.assertEqual(self.prepare(), first)
        self.assertFalse(self.log.exists())

    def test_install_retries_busy_rename_without_reinstalling(self):
        del os.environ["SPLAT_TRANSFORM_CLI"]
        store = self.folder / "store"
        rename = os.rename

        def fake_install(args, cwd, **kwargs):
            path = Path(cwd) / self.scan.CLI
            path.parent.mkdir(parents=True)
            path.write_bytes(b"installed")
            return subprocess.CompletedProcess(args, 0, "", "")

        def busy(src, dest):
            if publish.call_count < 10:
                raise PermissionError("busy")
            return rename(src, dest)

        with mock.patch.object(self.scan.shutil, "which", return_value="npm.cmd"), \
                mock.patch.object(subprocess, "run", side_effect=fake_install) as install, \
                mock.patch.object(os, "rename", side_effect=busy) as publish, \
                mock.patch.object(time, "sleep") as pause:
            command = self.scan.converter(store)
        self.assertEqual(Path(command[1]).read_bytes(), b"installed")
        install.assert_called_once()
        self.assertEqual(pause.call_args_list, [mock.call(1.0)] * 9)

    def test_windows_header_is_normalized_only_in_temporary_input(self):
        self.src = self.src.rename(self.folder / "scan.ply")
        raw = HEADER.replace("\n", "\r\n").encode() + b"\r\n" * 56
        self.src.write_bytes(raw)
        expected = HEADER.encode() + b"\r\n" * 56
        real = subprocess.run

        def inspect(args, **kwargs):
            path = Path(args[2] if "--info=json" in args else args[-2])
            self.assertEqual(path.read_bytes(), expected)
            return real(args, timeout=10, **kwargs)

        with mock.patch.object(self.scan.subprocess, "run", side_effect=inspect):
            result = self.prepare()
        self.assertEqual(self.src.read_bytes(), raw)
        self.assertEqual(result.format, "odd-ply")
        self.assertEqual(len(list(self.out.iterdir())), 2)

    def test_paths_record_and_reuse(self):
        self.src = self.src.rename(self.folder / "東京 & 50% %PATH%.spz")
        result = self.prepare()
        self.assertEqual(result.ply, self.out / (self.src.stem + ".from-spz.ply"))
        self.assertEqual((result.format, result.converted, result.lod, result.sky), ("spz", True, None, None))
        self.assertIn("original PLY", " ".join(self.messages))
        info, convert = map(json.loads, self.log.read_text(encoding="utf-8").splitlines())
        self.assertEqual(info[0], str(self.src))
        self.assertEqual(convert[-2], str(self.src))
        record = json.loads(Path(str(result.ply) + ".json").read_bytes())
        self.assertEqual(record["lodCounts"], [2])
        self.assertEqual(record["splats"], 2)
        self.assertEqual(record["convertedSize"], result.ply.stat().st_size)
        self.log.unlink()
        self.assertEqual(self.prepare(), result)
        self.assertFalse(self.log.exists())
        self.assertEqual(self.src.read_bytes(), b"scan")

    def test_changed_source_and_existing_outputs_are_safe(self):
        self.src.write_bytes(b"a" * (9 * 1024 * 1024))
        first = self.prepare().ply
        before = first.read_bytes()
        self.src.write_bytes(b"a" * (9 * 1024 * 1024 - 1) + b"b")
        second = self.prepare().ply
        self.assertEqual(second.name, "room.from-spz-2.ply")
        self.assertEqual(self.prepare().ply, second)
        self.assertEqual(first.read_bytes(), before)
        Path(str(second) + ".json").write_bytes(b"invalid")
        self.assertEqual(self.prepare().ply.name, "room.from-spz-3.ply")
        self.assertEqual(second.read_bytes(), before)

    def test_bad_output_is_removed(self):
        for mode, reason in [("fail", "7"), ("short", "count|expected"), ("linear", "opacity"),
                             ("truncated", "truncated|short")]:
            with self.subTest(mode=mode):
                os.environ["FAKE_MODE"] = mode
                with self.assertRaises(self.scan.ScanError) as error:
                    self.prepare()
                self.assertRegex(str(error.exception), reason)
                self.assertIn("fake converter diagnostic", str(error.exception))
                self.assertEqual(list(self.out.iterdir()), [])

    def test_low_disk_stops_before_conversion(self):
        with mock.patch.object(self.scan.shutil, "disk_usage", return_value=mock.Mock(free=543)):
            with self.assertRaises(self.scan.ScanError) as error:
                self.prepare()
        self.assertIn("543", str(error.exception))
        self.assertIn("546", str(error.exception))  # ceil(2 * 4 * (14 + 45 + 3) * 1.1)
        self.assertEqual(len(self.log.read_bytes().splitlines()), 1)
        self.assertEqual(list(self.out.iterdir()), [])

    def test_concurrent_installs(self):
        del os.environ["SPLAT_TRANSFORM_CLI"]
        store = self.folder / "store & %TEMP%"
        barrier = threading.Barrier(2, timeout=5)
        cli = Path("node_modules/@playcanvas/splat-transform/bin/cli.mjs")

        def fake_install(args, cwd, **kwargs):
            self.assertEqual(args[:2], ["npm.cmd", "ci"])
            self.assertFalse(kwargs.get("shell"))
            self.assertFalse(any(str(store) in str(a) for a in args))
            for name in ("package.json", "package-lock.json"):
                self.assertEqual((Path(cwd) / name).read_bytes(), (ROOT / "core/tools/splat-transform" / name).read_bytes())
            path = Path(cwd) / cli
            path.parent.mkdir(parents=True)
            path.write_bytes(b"installed")
            barrier.wait()
            return subprocess.CompletedProcess(args, 0, "", "")

        with mock.patch.object(self.scan.shutil, "which", return_value="npm.cmd"), \
                mock.patch.object(self.scan.subprocess, "run", side_effect=fake_install), \
                ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(self.scan.converter, store) for _ in range(2)]
            installed = store / "splat-transform-3.13.1"
            for future in futures:
                self.assertEqual(future.result(timeout=10), ["node", str(installed / cli)])
        self.assertEqual(list(store.iterdir()), [installed])
        self.assertEqual((installed / cli).read_bytes(), b"installed")
