"""The effects' sounds (core/tools/effectsound.py): what each one is, where it lands, and what the tool refuses.
Nothing here needs ffmpeg. No sample is compared with a stored value: runs are compared with each other."""
import copy
import json
import math
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "core/tools"))
import effectsound as fx  # noqa: E402

SR = fx.SR


def cue(key="ripple#0:start", sound="wave", t0=2.0, t1=4.0, **more):
    return dict({"key": key, "from": "EFFECTS[0]", "sound": sound, "steady": sound in ("hush", "wind"), "t0": t0, "t1": t1,
                 "gain": 0}, **more)


def doc(*cues, frames=300):
    return dict(format="splat-walkthrough-sound", version=1, fps=30, frames=frames, cues=list(cues))


def tonality(x):
    """How far the strongest narrow peak stands above the 1/3-octave-smoothed spectrum, dB: stepcheck.py's measure
    ([steps-pitchless]), on the loudest of the 350 ms windows."""
    n, size = int(0.35 * SR), 1 << 15
    seg = max((x[i:i + n] for i in range(0, len(x) - n + 1, n // 4)), key=lambda part: (part ** 2).sum())
    f = np.fft.rfftfreq(size, 1 / SR)
    level = 20 * np.log10(np.abs(np.fft.rfft(seg * np.hanning(n), size)) + 1e-12)
    octave = np.log2(np.maximum(f, 1))
    return max(level[k] - np.median(level[np.abs(octave - octave[k]) < 1 / 6]) for k in np.where((f > 120) & (f < 4000))[0])


class RecipeTests(unittest.TestCase):
    def test_each_sound_has_its_length_quiet_ends_and_unit_level(self):
        self.assertEqual(set(fx.RECIPES), {"arrive", "sweep", "wave", "fall", "hush", "wind"})
        for name, (make, level) in fx.RECIPES.items():
            self.assertLessEqual(level, 6)
            for seconds in (0.1, 0.6, 2, 6):
                with self.subTest(name=name, seconds=seconds):
                    x = make(seconds, np.random.default_rng(3))
                    self.assertEqual(x.shape, (round(seconds * SR), 2))
                    self.assertTrue(np.isfinite(x).all())
                    self.assertEqual(np.abs(x[[0, -1]]).max(), 0)
                    self.assertLess(np.abs(x[:24]).max(), 0.15 * np.abs(x).max())  # 0.5 ms in: no click
                    self.assertLess(abs(20 * math.log10(fx.loudest(x))), 0.01)
                    self.assertLess(np.abs(x).max(), 10)  # no lone spike

    def test_no_sound_has_a_pitch(self):
        # Twelve seeds of each sound at 0.6, 2 and 6 s measured 14.1 dB at most (white noise 12.2). A sine is the control.
        MARK = 16
        for name, (make, _) in fx.RECIPES.items():
            for seconds in (0.6, 2):
                with self.subTest(name=name, seconds=seconds):
                    self.assertLess(tonality(make(seconds, np.random.default_rng(5)).mean(1)), MARK)
        t = np.arange(SR) / SR
        self.assertGreater(tonality(np.sin(2 * np.pi * 440 * t) + 0.05 * np.random.default_rng(1).normal(size=SR)), MARK + 10)

    def test_the_low_end_is_what_a_phone_hears(self):
        for name, (make, _) in fx.RECIPES.items():
            power = np.abs(np.fft.rfft(make(2, np.random.default_rng(2)).mean(1))) ** 2
            f = np.fft.rfftfreq(2 * SR, 1 / SR)
            self.assertLess(power[f < 55].sum() / power.sum(), 0.05, name)


class LayerTests(unittest.TestCase):
    N = 10 * SR

    def test_level_and_place_in_time(self):
        layer = fx.render(doc(cue(), cue("snow#0:start", "hush", 6, 9, rise=0.5, fall=0.5, gain=-3)), self.N)
        self.assertEqual(layer.shape, (self.N, 2))
        a, b, c, d = (round(s * SR) for s in (2, 4, 6, 9))
        for quiet in (layer[:a], layer[b:c], layer[d:]):
            self.assertEqual(np.abs(quiet).max(), 0)
        for part, want in ((layer[a:b], fx.RECIPES["wave"][1]), (layer[c:d], fx.RECIPES["hush"][1] - 3)):
            self.assertLess(abs(20 * math.log10(fx.loudest(part)) - want), 0.5)

    def test_runs_repeat_and_cues_do_not_change_each_other(self):
        one = fx.render(doc(cue()), self.N)
        self.assertTrue(np.array_equal(one, fx.render(doc(cue()), self.N)))
        more = fx.render(doc(cue("dissolve#0:start", "sweep", 6, 8), cue()), self.N)
        self.assertTrue(np.array_equal(more[:5 * SR], one[:5 * SR]))
        self.assertFalse(np.array_equal(one, fx.render(doc(cue("ripple#1:start")), self.N)))

    def test_either_end_of_the_film_cuts_a_sound(self):
        early = fx.render(doc(cue(t0=-1, t1=1)), self.N)
        late = fx.render(doc(cue(t0=9, t1=12), cue("at#0", "wave", 11, 12)), self.N)
        self.assertGreater(np.abs(early[:SR]).max(), 0)
        self.assertEqual(np.abs(early[SR:]).max(), 0)
        self.assertGreater(np.abs(late[9 * SR:]).max(), 0)
        self.assertEqual(np.abs(late[:9 * SR]).max(), 0)
        self.assertEqual(np.abs(np.vstack([early[0], late[-1]])).max(), 0)  # cut with a fade, not a click

    def test_steady_sounds(self):
        rms = lambda x: math.sqrt((x ** 2).mean())
        held = fx.render(doc(cue("snow#0:start", "hush", -8, None, rise=4, fall=0)), self.N)
        self.assertLess(abs(20 * math.log10(rms(held[SR // 10:SR]) / rms(held[-SR:-SR // 10]))), 1.5)
        grows = fx.render(doc(cue("snow#0:start", "hush", 1, 9, rise=4, fall=2)), self.N)
        self.assertEqual(np.abs(grows[:SR]).max(), 0)
        self.assertLess(rms(grows[SR:2 * SR]), 0.3 * rms(grows[5 * SR:6 * SR]))
        self.assertLess(rms(grows[8 * SR + SR // 2:9 * SR]), 0.3 * rms(grows[5 * SR:6 * SR]))
        self.assertEqual(np.abs(grows[9 * SR:]).max(), 0)

    def test_a_sound_leaves_with_its_place(self):
        whole = fx.render(doc(cue("at#0", "wind", 0, None, rise=0, fall=0)), self.N)
        part = fx.render(doc(cue("at#0", "wind", 0, None, rise=0, fall=0, stays=[[0, 3], [6, None]])), self.N)
        fade = round(0.15 * SR)
        self.assertEqual(np.abs(part[3 * SR:6 * SR]).max(), 0)
        self.assertTrue(np.array_equal(part[:3 * SR - fade], whole[:3 * SR - fade]))
        self.assertTrue(np.array_equal(part[6 * SR + fade:], whole[6 * SR + fade:]))
        self.assertLess(np.abs(part[3 * SR - 24:3 * SR]).max(), 0.02 * np.abs(whole).max())


class DocumentTests(unittest.TestCase):
    """What the tool reads from the project folder. It runs as a program, so a film with no cues can be seen to load nothing."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / "film"
        for name in ("tools/out", "src", "public"):
            (self.root / name).mkdir(parents=True)
        for name in ("ff.py", "effectsound.py"):
            shutil.copyfile(ROOT / "core/tools" / name, self.root / "tools" / name)
        self.write("tools/out/timeline.json", json.dumps(dict(fps=30, frames=300)))
        self.write("src/blocking.ts", 'export const SOUNDS: SoundCue[] = [{ on: "effects" }];\n')

    def write(self, name, text):
        (self.root / name).write_text(text, encoding="utf-8")

    def bed(self):
        code = ("import sys; sys.path.insert(0, 'tools'); import effectsound; print(effectsound.film_bed('public/none.wav')); "
                "print('numpy' in sys.modules)")
        return subprocess.run([sys.executable, "-I", "-c", code], cwd=self.root, capture_output=True, text=True, timeout=60)

    def test_a_film_with_no_cues_gets_its_own_bed_back_and_loads_nothing(self):
        self.write("tools/out/sound.json", json.dumps(doc(cue())))  # left over
        for text in ("", "export const SOUNDS: SoundCue[] = [];", "export const SOUNDS = [ /* { on: \"snow\" } */ ] as SoundCue[];",
                     "// export const SOUNDS = [{ on: 'effects' }];", "/*\nexport const SOUNDS = [{}];\n*/",
                     "export const SOUNDS: SoundCue[] = [\n  // { on: \"effects\" }\n];", 'const x = "SOUNDS = [{";'):
            with self.subTest(text=text):
                self.write("src/blocking.ts", text)
                r = self.bed()
                self.assertEqual((r.returncode, r.stdout, r.stderr), (0, "('public/none.wav', None)\nFalse\n", ""))
        (self.root / "src/blocking.ts").unlink()
        self.assertEqual(self.bed().stdout, "('public/none.wav', None)\nFalse\n")

    def test_a_list_that_cannot_be_read_here_is_never_taken_for_an_empty_one(self):
        forms = ('export { SOUNDS } from "./cues.ts";', 'export { list as SOUNDS } from "./cues.ts";',
                 'export const SOUNDS: { on: string; gain?: number }[] = [{ on: "effects" }];',
                 'export const SOUNDS: SoundCue[] = [].concat([{ on: "effects" }]);', "export const SOUNDS = []\n  .concat(more);",
                 'export const SOUNDS: SoundCue[] = [];\nSOUNDS.push({ on: "effects" });', "export const { SOUNDS } = cues;",
                 "export let SOUNDS: SoundCue[];\nSOUNDS = made();", "export const SOUNDS = [...base];",
                 "export const SOUNDS: SoundCue[] = [] as SoundCue[] || made();")
        for text in forms:
            with self.subTest(text=text):
                self.write("src/blocking.ts", text)
                (self.root / "tools/out/sound.json").unlink(missing_ok=True)
                r = self.bed()  # not exported: said, one way or the other
                self.assertIn("node scripts/export-timeline.mts", r.stdout + r.stderr)
                self.write("tools/out/sound.json", "{")  # exported: read, so a broken one is refused
                self.assertEqual(self.bed().returncode, 1)
        self.write("src/blocking.ts", 'export * from "./cues.ts";\n')  # it may bring SOUNDS: the export knows
        self.assertEqual(self.bed().returncode, 1)
        (self.root / "tools/out/sound.json").unlink()
        self.assertEqual(self.bed().stdout, "('public/none.wav', None)\nFalse\n")

    def test_plainly_empty_lists(self):
        self.write("tools/out/sound.json", "{")  # reading it would fail
        for text in ("export const SOUNDS: { on: string; gain?: number }[] = [];", "export const SOUNDS = []\nexport const A = 1;",
                     "export const SOUNDS = [] satisfies SoundCue[];", "export const SOUNDS = [] as const, B = 2;",
                     "export const SOUNDS: SoundCue[] = []", "const SOUNDS: SoundCue[] = [];  // SOUNDS.push(x)\n"):
            with self.subTest(text=text):
                self.write("src/blocking.ts", text)
                self.assertEqual(self.bed().stdout, "('public/none.wav', None)\nFalse\n")

    def test_cues_that_match_nothing_cost_nothing(self):
        self.write("tools/out/sound.json", json.dumps(doc()))
        r = self.bed()
        self.assertTrue(r.stdout.endswith("('public/none.wav', None)\nFalse\n"), r.stdout + r.stderr)

    def test_a_missing_export_is_named(self):
        r = self.bed()
        self.assertEqual(r.returncode, 1)
        self.assertIn("node scripts/export-timeline.mts", r.stderr)
        self.write("src/blocking.ts", "export const SOUNDS = made();\n")  # cannot be read here: say so and go on
        r = self.bed()
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("WARNING", r.stdout)

    def test_a_bad_document_is_refused_without_a_traceback(self):
        good = doc(cue())
        def edit(**kw): return json.dumps(dict(good, **kw))
        def cued(**kw): return json.dumps(doc(dict(cue(), **kw)))
        long = cue(**{"from": "x\n" * 500 + "\x1b[31m"}, gain=99)
        bad = ["", "[]", "null", "{", edit(format="x"), edit(version=2), edit(cues={}), edit(cues=[1]), edit(cues=[cue()] * 257),
               edit(frames=301), edit(fps=25), edit(cues=[{}]), cued(sound="boom"), cued(sound=["wave"]), cued(sound="hush"),
               cued(steady="yes"), cued(t0="2"), cued(t0=True), cued(t0=None), cued(t1=None), cued(t1=1), cued(t1=1e9),
               cued(gain=40), cued(key=3), cued(rise=-1), cued(stays=[[2, 1]]), cued(stays=[[0]]), cued(stays="all"),
               json.dumps(good).replace('"gain": 0', '"gain": NaN'), json.dumps(good).replace("2.0", "1e999"), json.dumps(doc(long)),
               "[" * 100000]
        for text in bad:
            with self.subTest(text=text[:200]):
                self.write("tools/out/sound.json", text)
                r = self.bed()
                self.assertEqual(r.returncode, 1, r.stdout)
                self.assertNotIn("Traceback", r.stderr)
                self.assertRegex(r.stderr, r"^FAIL: ")
                self.assertEqual(len(r.stderr.strip().splitlines()), 1)
                self.assertLess(len(r.stderr), 300)
                self.assertNotIn("\x1b", r.stderr)


if __name__ == "__main__":
    unittest.main()
