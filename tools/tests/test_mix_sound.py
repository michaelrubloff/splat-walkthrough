"""The two mixers with the effects' sounds (core/tools/effectsound.py).

StandInTests need no ffmpeg: each mixer runs in a throwaway project whose ff.py records the calls it is given. A film
with no cues must ask ffmpeg for exactly what the mixers asked for before cues existed; mix_commands.json holds that
list. MixedFilmTests run ffmpeg on a short synthetic bed and voice, and are skipped where there is none.
"""
import json
import math
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
TOOLS = ROOT / "core/tools"
RECORDED = Path(__file__).with_name("mix_commands.json")
SR = 48000

# ff.py with the calls that start another program replaced. Its options, numbers and paths stay the real ones.
STAND_IN = '''
import atexit, json, os, sys
import ff_real
from ff_real import *
from ff_real import ROOT, NAME, BSF, NULL
CALLS = []
def _text(a):
    a = str(a).replace("\\\\", "/")
    if a == NULL.replace("\\\\", "/"): return "<null>"
    return "<tmp>/" + a.rsplit("/", 1)[1] if a.endswith("_2pass") else a
def _note(name, *args): CALLS.append([name, *map(_text, args)])
def ffmpeg(*args):
    _note("ffmpeg", *args)
    if args[-1] != NULL: open(args[-1], "ab").close()
def probe(*args):
    _note("probe", *args)
    return "480000" if "stream=duration_ts" in args else "10.0"
def frames(path, stream="v:0"):
    _note("frames", path, stream)
    return 300 if "brand" in path else 240 if os.path.exists("brand") else 300
def fps(path): _note("fps", path); return 30.0
def mib(path): return 5.0
def subs_filter(ass="tts/subs.ass"): return "<subs>"
def loudness(path, af):
    _note("loudness", path, af)
    i, tp = ("-20.02", "-3.10") if path.endswith("mix.wav") else ("-36.40", "-14.20")
    return dict(input_i=i, input_tp=tp, input_lra="4.00", input_thresh="-46.50", target_offset="0.10")
def _save():
    with open("calls.json", "w", encoding="utf-8") as f:
        json.dump(dict(calls=CALLS, modules=sorted({m.split(".")[0] for m in sys.modules} & {"numpy", "scipy"})), f)
atexit.register(_save)
'''
CASES = {
    "mixbed": ["mixbed.py", "--master", "out/film_master_v1.mp4", "--out", "film_v1"],
    "mixvo": ["mixvo.py", "--master", "out/film_master_v1.mp4", "--out", "film_v1"],
    "mixvo with a brand layer": ["mixvo.py", "--master", "out/film_master_v1.mp4", "--out", "film_v1",
                                 "--brand", "out/film_brand_v1.mov"],
}
FILM = 'export const EFFECTS = [{ kind: "snow", at: 1, grow: 2 }];\n'
CUED = FILM + 'export const SOUNDS: SoundCue[] = [{ on: "effects" }];\n'


def project(parent, tools=TOOLS, stand_in=False):
    root = Path(parent) / "film"
    for name in ("tools/out", "public", "out", "src", "tts"):
        (root / name).mkdir(parents=True)
    for name in ("ff.py", "mixbed.py", "mixvo.py", "effectsound.py"):
        if (Path(tools) / name).exists():
            shutil.copyfile(Path(tools) / name, root / "tools" / name)
    if stand_in:
        (root / "tools/ff.py").replace(root / "tools/ff_real.py")
        (root / "tools/ff.py").write_text(STAND_IN, encoding="utf-8")
        for name in ("public/ambience.wav", "public/vo.wav", "out/film_master_v1.mp4", "out/film_vo.srt"):
            (root / name).touch()
    (root / "src/blocking.ts").write_text(FILM, encoding="utf-8")
    return root


def run(root, *args):
    return subprocess.run([sys.executable, "-I", str(root / "tools" / args[0]), *map(str, args[1:])], cwd=root,
                          capture_output=True, text=True, encoding="utf-8", timeout=120)


def record(root, case):
    if "brand" in case:
        (root / "brand").touch()
    r = run(root, *CASES[case])
    if not (root / "calls.json").exists():
        raise AssertionError(r.stdout + r.stderr)
    said = json.loads((root / "calls.json").read_text(encoding="utf-8"))
    return dict(calls=said["calls"], stdout=r.stdout.splitlines(), exit=r.returncode), said["modules"], r


class StandInTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = project(tmp.name, stand_in=True)

    def test_a_film_with_no_cues_asks_ffmpeg_for_what_it_always_did(self):
        want = json.loads(RECORDED.read_text(encoding="utf-8"))
        # left over from a time when the film had cues; the film no longer asks for them
        (self.root / "tools/out/sound.json").write_text("{}", encoding="utf-8")
        for text in (FILM, FILM + "export const SOUNDS: SoundCue[] = [];\n"):
            (self.root / "src/blocking.ts").write_text(text, encoding="utf-8")
            for case in sorted(CASES, key=lambda name: "brand" in name):
                with self.subTest(case=case, text=text):
                    got, modules, r = record(self.root, case)
                    self.assertEqual(got, want[case], r.stderr)
                    self.assertEqual(modules, [])
                    self.assertEqual([p.name for p in (self.root / "tools/out").iterdir()], ["sound.json"])
            (self.root / "brand").unlink()

    def test_the_picture_options_are_still_required(self):
        for tool, need in (("mixbed.py", "--master/-Master, --out/-Out"), ("mixvo.py", "--master/-Master, --out/-Out")):
            r = run(self.root, tool)
            self.assertEqual(r.returncode, 2)
            self.assertIn(f"{tool}: error: the following arguments are required: {need}\n", r.stderr)
            r = run(self.root, tool, "--master", "out/film_master_v1.mp4")
            self.assertIn(f"{tool}: error: the following arguments are required: --out/-Out\n", r.stderr)

    def test_a_film_whose_cues_were_not_exported_stops_before_any_mix(self):
        (self.root / "src/blocking.ts").write_text(CUED, encoding="utf-8")
        for case in ("mixbed", "mixvo"):
            got, _, r = record(self.root, case)
            self.assertEqual(got["exit"], 1)
            self.assertIn("node scripts/export-timeline.mts", r.stderr)
            self.assertFalse((self.root / "public/mix.wav").exists())

    def test_cues_with_no_bed_to_go_in_are_not_dropped_in_silence(self):
        (self.root / "public/ambience.wav").unlink()
        _, _, r = record(self.root, "mixvo")
        self.assertNotIn("WARNING", r.stdout)
        (self.root / "src/blocking.ts").write_text(CUED, encoding="utf-8")
        got, _, r = record(self.root, "mixvo")
        self.assertIn("WARNING", r.stdout)
        self.assertEqual(got["exit"], 0)
        for tool in ("mixbed.py", "mixvo.py"):
            r = run(self.root, tool, "--sound-only")
            self.assertEqual(r.returncode, 1)
            self.assertIn("public/ambience.wav is missing", r.stderr)

    def test_cues_built_by_code_with_no_bed_are_not_dropped_in_silence(self):
        (self.root / "public/ambience.wav").unlink()
        (self.root / "src/blocking.ts").write_text(FILM + "export const SOUNDS = made();\n", encoding="utf-8")
        got, _, r = record(self.root, "mixvo")
        self.assertIn("WARNING", r.stdout)
        self.assertEqual(got["exit"], 0)

    def test_sound_only_succeeds_when_only_the_loudness_mark_is_missed(self):
        r = run(self.root, "mixbed.py", "--sound-only", "--lufs", "-10")  # the stand-in's mix measures -20.02
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("WARNING", r.stdout)
        self.assertNotIn("FAIL", r.stdout)
        self.assertTrue((self.root / "public/mix.wav").exists())
        r = run(self.root, "mixbed.py", "--sound-only")
        self.assertEqual(r.returncode, 0)
        self.assertNotIn("WARNING", r.stdout)
        r = run(self.root, *CASES["mixbed"], "--lufs", "-10")  # a delivery still fails
        self.assertEqual(r.returncode, 1)
        self.assertIn("FAIL (within 0.7 LU of -10", r.stdout)


def cue(sound, t0, t1, key="ripple#0:start", **more):
    return dict({"key": key, "from": "EFFECTS[0]", "sound": sound, "steady": sound in ("hush", "wind"), "t0": t0, "t1": t1, "gain": 0}, **more)


@unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "needs ffmpeg and ffprobe")
class MixedFilmTests(unittest.TestCase):
    """A 10 s bed of quiet noise with a knock each second, and a voice that speaks from 1 to 5 s."""
    N = 10 * SR

    def setUp(self):
        import numpy as np
        from scipy.io import wavfile
        self.np, self.wav = np, wavfile
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = project(tmp.name)
        rng = np.random.default_rng(4)
        t = np.arange(self.N) / SR
        bed = 0.01 * rng.normal(size=(self.N, 2)) + (0.08 * np.exp(-(t % 1) / 0.03) * rng.normal(size=self.N))[:, None]
        self.save("public/ambience.wav", bed)
        speaks = ((t > 1) & (t < 5)) * (0.6 + 0.4 * np.sin(2 * np.pi * 3 * t))
        self.save("public/vo.wav", 0.1 * speaks * rng.uniform(-1, 1, self.N))
        self.text("tools/out/timeline.json", json.dumps(dict(fps=30, frames=300)))

    def text(self, name, text):
        (self.root / name).write_text(text, encoding="utf-8")

    def save(self, name, x):
        self.wav.write(self.root / name, SR, (self.np.clip(x, -1, 1) * 32767).astype(self.np.int16))

    def cues(self, *cues):
        self.text("src/blocking.ts", CUED if cues else FILM)
        self.text("tools/out/sound.json", json.dumps(dict(format="splat-walkthrough-sound", version=1, fps=30, frames=300, cues=cues)))

    def mix(self, tool, *args):
        """The mix as samples, read back by ffmpeg, and what the tool printed."""
        r = run(self.root, tool, *(args or ["--sound-only"]))
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(self.root / "public/mix.wav"), "-f", "f64le", "-"],
                             capture_output=True, check=True, timeout=60).stdout
        x = self.np.frombuffer(raw).reshape(-1, 2)
        self.assertEqual(len(x), self.N)
        return x, r.stdout

    def level(self, x, a, b):
        part = x[round(a * SR):round(b * SR)]
        return 20 * math.log10(math.sqrt((part ** 2).mean()) + 1e-12)

    def test_no_voice(self):
        before = (self.root / "public/ambience.wav").read_bytes()
        self.cues()
        plain, _ = self.mix("mixbed.py")
        self.assertFalse((self.root / "tools/out/bed_fx.wav").exists())
        self.cues(cue("sweep", 6, 8))
        mixed, said = self.mix("mixbed.py")
        measured = subprocess.run(["ffmpeg", "-hide_banner", "-i", str(self.root / "public/mix.wav"), "-af", "loudnorm=print_format=json",
                                   "-f", "null", "-"], capture_output=True, text=True, timeout=60).stderr
        got = json.loads(measured[measured.rindex("{"):measured.rindex("}") + 1])
        self.assertLessEqual(abs(float(got["input_i"]) + 20), 0.7)
        self.assertLessEqual(float(got["input_tp"]), -1.5)
        self.assertRegex(said, r"6\.00 s +sweep +ripple#0:start +EFFECTS\[0\]")
        self.assertEqual((self.root / "public/ambience.wav").read_bytes(), before)
        # against the same moments without the cue: the rest only moves by the gain, the cue's own time comes up
        shift = [self.level(mixed, a, b) - self.level(plain, a, b) for a, b in ((0.1, 2), (2, 5.9), (8.2, 9.9), (6.5, 7.5))]
        self.assertLess(max(shift[:3]) - min(shift[:3]), 0.2)
        self.assertGreater(shift[3] - shift[0], 6)

    def test_the_bed_with_sounds_is_the_bed_everywhere_else(self):
        self.cues(cue("wave", 6, 8))
        self.mix("mixbed.py")
        rate, x = self.wav.read(self.root / "tools/out/bed_fx.wav")
        _, bed = self.wav.read(self.root / "public/ambience.wav")
        self.assertEqual((rate, x.dtype, x.shape), (SR, self.np.float32, bed.shape))
        same = (x == bed.astype(self.np.float32) / 32768).all(1)
        self.assertTrue(same[:6 * SR].all() and same[8 * SR:].all())
        self.assertLess(same[6 * SR:8 * SR].mean(), 0.01)

    def test_a_silent_bed_stays_silent_outside_the_cue(self):
        self.save("public/ambience.wav", self.np.zeros((self.N, 2)))
        self.cues(cue("arrive", 3, 5))
        _, said = self.mix("mixbed.py")
        self.assertIn("WARNING: the bed is silent", said)
        _, x = self.wav.read(self.root / "tools/out/bed_fx.wav")
        self.assertEqual(float(abs(x[:3 * SR]).max() + abs(x[5 * SR:]).max()), 0)
        self.assertGreater(float(abs(x[3 * SR:5 * SR]).max()), 0)

    def test_under_a_voice_a_sound_is_ducked_with_the_bed(self):
        self.cues()
        plain, _ = self.mix("mixvo.py")
        # a steady sound over the whole film, so that its two moments differ only by the voice
        self.cues(cue("wind", 0, None, rise=0, fall=0, gain=6))
        mixed, _ = self.mix("mixvo.py")
        heard = mixed - plain  # the voice and the bed are the same in both
        self.assertGreater(self.level(mixed, 7, 9.5) - self.level(plain, 7, 9.5), 3)
        self.assertLess(self.level(heard, 2, 4.8), self.level(heard, 7, 9.5) - 3)

    def test_sound_only_is_the_full_mix(self):
        master, mix = self.root / "out/film_master_v1.mp4", self.root / "public/mix.wav"
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=size=32x32:rate=30:duration=10", "-c:v", "libx264",
                        "-preset", "ultrafast", str(master)], check=True, timeout=60)
        self.cues(cue("fall", 2, 4))
        for tool in ("mixvo.py", "mixbed.py"):
            with self.subTest(tool=tool):
                self.mix(tool)
                alone = mix.read_bytes()
                self.assertEqual([p.name for p in (self.root / "out").glob("film_v1*")], [])
                mix.unlink()
                # Both make the mix before they encode. mixvo stops at its missing subtitles and mixbed at an empty
                # master, which it opens only after the mix: the encodes are not what is tested.
                if tool == "mixbed.py":
                    master.write_bytes(b"")
                self.assertNotEqual(run(self.root, tool, "--master", "out/film_master_v1.mp4", "--out", "film_v1").returncode, 0)
                self.assertEqual(mix.read_bytes(), alone)
                for made in (self.root / "out").glob("film_v1*"):
                    made.unlink()


if __name__ == "__main__":
    unittest.main()
