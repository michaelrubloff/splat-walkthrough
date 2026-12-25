"""The fit, on made-up colors that were graded with known values."""
import json
import subprocess
import sys
import unittest
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "core/tools"))
import lookgrade as lg
import lookstats as ls

TONE = [0, 0.09, 0.17, 0.27, 0.4, 0.55, 0.68, 0.8, 0.95]
KNOWN = {**lg.NEUTRAL, "tone": TONE, "shadows": [-0.03, 0, 0.08], "mids": [0.04, 0, -0.05], "highlights": [0.03, 0.01, -0.08]}
NIGHT = {**KNOWN, "amount": 0.7, "saturation": 1.5, "tone": [0, 0.067, 0.085, 0.134, 0.154, 0.169, 0.177, 0.186, 0.201]}


def colors(n=40000, seed=3):
    """Colors over the whole range: any brightness, moderate color."""
    rng = np.random.default_rng(seed)
    return np.clip(rng.random((n, 1)) + rng.uniform(-0.2, 0.2, (n, 3)), 0, 1)


class LookGradeTests(unittest.TestCase):
    def check(self, grade):
        """Finite, in the look file's ranges and never falling."""
        tone = grade["tone"]
        self.assertEqual(len(tone), 9)
        self.assertTrue(all(0 <= v <= 1 for v in tone) and all(b >= a for a, b in zip(tone, tone[1:])), tone)
        self.assertTrue(0 <= grade["saturation"] <= 2)
        for name in lg.SHIFTS:
            self.assertTrue(all(abs(v) <= 0.5 for v in grade[name]), grade[name])
        json.dumps(grade, allow_nan=False)

    def test_python_and_the_engine_grade_alike(self):
        some = np.concatenate([colors(180), np.random.default_rng(1).uniform(-0.2, 1.5, (20, 3))])
        grades = [lg.NEUTRAL, KNOWN, NIGHT, {**KNOWN, "saturation": 0, "shadows": [0.5, -0.5, 0.5]}]
        source = (ROOT / "core/src/fxMath.ts").as_uri()
        script = (f"import {{ gradeColor, gradeShift }} from {json.dumps(source)};\nlet text = '';\n"
                  "for await (const chunk of process.stdin) text += chunk;\nconst { colors, grades } = JSON.parse(text);\n"
                  "const full = grades.map(g => ({ ...g, shadows: gradeShift(g.shadows), mids: gradeShift(g.mids), highlights: gradeShift(g.highlights) }));\n"
                  "console.log(JSON.stringify(full.map(g => colors.map(c => gradeColor(c, g, 0.8)))));")
        run = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True, timeout=60,
                             input=json.dumps({"colors": some.tolist(), "grades": grades}))
        self.assertEqual(run.returncode, 0, run.stderr)
        for grade, engine in zip(grades, json.loads(run.stdout)):
            np.testing.assert_allclose(lg.apply_grade(some, grade, 0.8), engine, atol=1e-6)

    def test_known_grades_are_found(self):
        still = colors()
        for saturation in (0.6, 1.0, 1.4):
            reference = lg.apply_grade(still, {**KNOWN, "saturation": saturation})
            grade, _ = lg.fit_grade([still], reference)
            self.check(grade)
            self.assertAlmostEqual(grade["saturation"], saturation, delta=0.05)
            np.testing.assert_allclose(grade["tone"], TONE, atol=0.03)
            self.assertLess(np.abs(lg.apply_grade(still, grade) - reference).mean(), 0.006)

    def test_a_picture_fitted_to_itself_does_not_change(self):
        for still in (colors(), colors() * [0.5, 0.4, 0.45] + 0.1, colors() ** 3):
            grade, warnings = lg.fit_grade([still], still)
            self.assertLess(np.abs(lg.apply_grade(still, grade) - still).max(), 1 / 255)
            self.assertEqual(warnings, [])

    def test_a_range_the_still_lacks_invents_nothing(self):
        still = colors() * 0.5
        for reference in (still * 0.4, still * 1.6, still + 0.2):
            grade, _ = lg.fit_grade([still], reference)
            self.check(grade)
            steps = np.diff(grade["tone"][4:])
            self.assertTrue((steps > 0).all() and (steps < 0.2).all(), grade["tone"])
            self.assertLess(np.ptp(steps), 0.05)

    def test_one_color_black_and_white_references_stay_finite_and_warn(self):
        for color in ([0.3, 0.4, 0.7], [0, 0, 0], [1, 1, 1]):
            grade, warnings = lg.fit_grade([colors()], np.tile(np.array(color, float), (5000, 1)))
            self.check(grade)
            self.assertRegex(" ".join(warnings), "flat filter")
        grade, warnings = lg.fit_grade([np.full((5000, 3), 0.4)], colors())
        self.check(grade)
        self.assertRegex(" ".join(warnings), "almost no color")

    def test_the_order_of_the_stills_and_a_second_run_change_nothing(self):
        a, b, reference = colors(30000), colors(50000, 5) * 0.6, colors(20000, 7) * [0.3, 0.35, 0.6]
        first = lg.fit_grade([a, b], reference)
        self.assertEqual(first, lg.fit_grade([b, a], reference))
        self.assertEqual(first, lg.fit_grade([a, b], reference))

    def test_leaving_lamps_out_of_a_night_finds_the_grade_and_keeping_them_does_not(self):
        still = colors(120000).reshape(300, 400, 3)
        truth = {**NIGHT, "amount": 1}
        night = lg.apply_grade(still, truth)
        for k in range(40):
            night[10 + 36 * (k // 5):, 20 + 76 * (k % 5):][:10, :10] = (1, 0.9, 0.7)
        picture = ls.Picture(night, np.ones((300, 400), bool))
        def error(reference):
            grade, _ = lg.fit_grade([still.reshape(-1, 3)], reference)
            return np.abs(lg.apply_grade(still, grade) - lg.apply_grade(still, truth)).mean()
        without, kept = error(ls.surfaces(picture)), error(picture.pixels)
        self.assertLess(without, 0.006)
        self.assertGreater(kept, 3 * without)


if __name__ == "__main__":
    unittest.main()
