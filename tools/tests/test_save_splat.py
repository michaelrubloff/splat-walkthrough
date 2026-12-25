import hashlib
import io
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest import mock

from test_scanin import FAKE, FIELDS, HEADER, NODE_DIR, PLAIN, ROOT

# Stands in for scripts/save-splat.mts: writes what FAKE_SAVE names and prints what the real script prints.
SCRIPT = r"""
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2), plan = JSON.parse(process.env.FAKE_SAVE);
writeFileSync("calls.json", JSON.stringify(args));
console.log("Effect  night (EFFECTS[0]): partly saved.");
if (plan.fail) { console.error("Nothing to save."); process.exit(1); }
if (!args.includes("--dry-run")) {
  mkdirSync("out/splats", { recursive: true });
  const out = "out/splats/" + plan.name, print = f => ({ size: readFileSync(f).length, sha256: createHash("sha256").update(readFileSync(f)).digest("hex") });
  copyFileSync("scan.ply", out + ".ply");
  const record = { format: "splat-walkthrough-saved-splat", version: 1, file: print(out + ".ply"), moved: false };
  if (plan.sky) { copyFileSync("sky.ply", out + "_sky.ply"); record.sky = { file: print(out + "_sky.ply") }; }
  if (plan.wrong) record.file.size++;
  writeFileSync(out + ".ply.json", JSON.stringify(record));
  console.log("Saved   " + process.cwd() + "/" + out + ".ply");
}
"""


class SaveSplatTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.project = Path(temp.name).resolve() / "Films & 100%"
        for folder in ("tools", "scripts"):
            (self.project / folder).mkdir(parents=True)
        for name in ("save_splat.py", "scanin.py"):
            shutil.copyfile(ROOT / "core/tools" / name, self.project / "tools" / name)
        (self.project / "scripts/save-splat.mts").write_text(SCRIPT, encoding="utf-8")
        (self.project / "scan.ply").write_bytes(PLAIN)
        (self.project / "sky.ply").write_bytes(PLAIN)
        self.out = self.project / "out/splats"

    def run_tool(self, *args, code=0, mode="", **plan):
        env = dict(os.environ, SPLAT_TRANSFORM_CLI=str(FAKE), FAKE_MODE=mode, PATH=NODE_DIR,
                   FAKE_SAVE=json.dumps({"name": "night", **plan}))
        # Run from elsewhere: the tool finds its own project.
        result = subprocess.run([sys.executable, "-I", self.project / "tools/save_splat.py", *args], cwd=ROOT, env=env,
                                capture_output=True, text=True, encoding="utf-8", timeout=30)
        self.assertEqual(result.returncode, code, result.stdout + result.stderr)
        self.assertNotIn("Traceback", result.stderr)
        return result

    def files(self):
        return sorted(p.name for p in self.out.glob("*")) if self.out.is_dir() else []

    def test_a_ply_is_the_script_s_own(self):
        result = self.run_tool("--time", "3", "--look", "a look", "--at", "1.5")
        self.assertEqual(json.loads((self.project / "calls.json").read_text()), ["--time", "3", "--look", "a look", "--at", "1.5"])
        self.assertIn("partly saved", result.stdout)
        self.assertNotIn("SPZ", result.stdout)
        self.assertEqual(self.files(), ["night.ply", "night.ply.json"])

    def test_a_refusal_keeps_its_exit_code_and_words(self):
        self.assertIn("Nothing to save.", self.run_tool("--time", "3", "--format", "spz", fail=True, code=1).stderr)
        self.assertEqual(self.files(), [])

    def test_a_dry_run_converts_nothing(self):
        self.run_tool("--time", "3", "--format", "spz", "--dry-run", mode="fail")
        self.assertEqual(self.files(), [])

    def test_spz_replaces_the_ply_it_was_made_from(self):
        name = "blue night & 50% #1"
        result = self.run_tool("--time", "3", "--format", "spz", name=name, sky=True)
        self.assertEqual(self.files(), [f"{name}.spz", f"{name}.spz.json", f"{name}_sky.spz"])
        record = json.loads((self.out / f"{name}.spz.json").read_text(encoding="utf-8"))
        data = (self.out / f"{name}.spz").read_bytes()
        self.assertEqual(record["spz"]["file"], {"size": len(data), "sha256": hashlib.sha256(data).hexdigest()})
        self.assertEqual(record["spz"]["sky"]["size"], 16)
        self.assertIn("rounds values", result.stdout)
        self.assertIn("260 MB", result.stdout)
        self.assertIn("survey", result.stdout)

    def test_keep_ply_keeps_both(self):
        self.run_tool("--time", "3", "--format", "spz", "--keep-ply")
        self.assertEqual(self.files(), ["night.ply", "night.ply.json", "night.spz", "night.spz.json"])

    def test_a_failed_conversion_keeps_the_ply_and_no_part(self):
        for mode, words in (("fail", "exit 7"), ("wrong-count", "splat count")):
            with self.subTest(mode):
                self.assertIn(words, self.run_tool("--time", "3", "--format", "spz", mode=mode, code=1).stderr)
                self.assertEqual(self.files(), ["night.ply", "night.ply.json"])

    def test_an_existing_spz_is_never_replaced(self):
        self.out.mkdir(parents=True)
        (self.out / "night.spz").write_bytes(b"mine")
        self.assertIn("already exists", self.run_tool("--time", "3", "--format", "spz", code=1).stderr)
        self.assertEqual((self.out / "night.spz").read_bytes(), b"mine")
        self.assertEqual(self.files(), ["night.ply", "night.ply.json", "night.spz"])

    def test_splats_too_far_out_for_spz_stay_a_ply(self):
        # SPZ holds positions up to 2,048 units at 12 fractional bits. Farther ones would come back in the wrong place.
        row = struct.pack("<14f", *(3000.0 if f == "y" else 0.0 for f in FIELDS))
        far = HEADER.encode() + bytes(56) + row
        (self.project / "sky.ply").write_bytes(far)
        result = self.run_tool("--time", "3", "--format", "spz", sky=True)
        self.assertEqual(self.files(), ["night.spz", "night.spz.json", "night_sky.ply"])
        self.assertIn("2,048", result.stdout)
        shutil.rmtree(self.out)
        (self.project / "scan.ply").write_bytes(far)
        self.assertIn("2,048", self.run_tool("--time", "3", "--format", "spz", code=1).stderr)
        self.assertEqual(self.files(), ["night.ply", "night.ply.json"])

    def test_a_sky_that_fails_for_another_reason_keeps_every_ply(self):
        self.assertIn("exit 7", self.run_tool("--time", "3", "--format", "spz", mode="fail-sky-spz", sky=True, code=1).stderr)
        self.assertEqual(self.files(), ["night.ply", "night.ply.json", "night_sky.ply"])

    def test_ctrl_c_while_the_sky_converts_keeps_every_ply(self):
        import save_splat
        import scanin
        self.run_tool("--time", "3", sky=True)
        real = scanin._run

        def interrupted(args, log):
            if str(args[-2]).endswith("_sky.ply"):
                raise KeyboardInterrupt
            return real(args, log)
        env = dict(SPLAT_TRANSFORM_CLI=str(FAKE), FAKE_MODE="", PATH=NODE_DIR)
        with mock.patch.dict(os.environ, env), mock.patch.object(scanin, "_run", interrupted):
            errors = io.StringIO()
            with self.assertRaises(KeyboardInterrupt), redirect_stderr(errors), redirect_stdout(io.StringIO()):
                save_splat.to_spz(self.out / "night.ply", False)
        self.assertIn("The PLY was kept", errors.getvalue())
        self.assertEqual(self.files(), ["night.ply", "night.ply.json", "night_sky.ply"])

    def test_paths_are_read_from_the_folder_the_command_was_given_in(self):
        self.run_tool("--time", "3", "--out", "saved/a.ply", "--look", "looks/blue.json", "--place", "saved.json")
        self.assertEqual(json.loads((self.project / "calls.json").read_text()),
                         ["--time", "3", "--out", str(ROOT / "saved/a.ply"), "--look", str(ROOT / "looks/blue.json"), "--place", "saved.json"])
        self.run_tool("--out")
        self.assertEqual(json.loads((self.project / "calls.json").read_text()), ["--out"])

    def test_a_ply_that_does_not_match_its_record_is_not_deleted(self):
        self.run_tool("--time", "3", "--format", "spz", wrong=True)
        self.assertIn("night.ply", self.files())


if __name__ == "__main__":
    unittest.main()
