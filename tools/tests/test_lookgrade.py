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

    def test_refine_keeps_a_match_including_pixel_rounding_and_an_amount_of_zero(self):
        still = colors(1000)
        for grade in (lg.NEUTRAL, NIGHT, {**KNOWN, "amount": 0}):
            target = lg.apply_grade(still, grade)
            for seen in (target, np.round(target * 255) / 255):
                result, warnings = lg.refine_grade([still], [seen], grade, grade)
                self.assertEqual((result, warnings), (grade, []))
                self.assertIsNot(result["tone"], grade["tone"])
        off = {**NIGHT, "amount": 0}
        self.assertEqual(lg.refine_grade([still], [still * 0.2], off, off)[0], off)

    def test_refine_corrects_a_render_bias_without_grading_the_render_twice(self):
        stills = [colors(3000) * 0.6, 0.35 + colors(5000, 1) * 0.65]
        original = {**NIGHT, "kind": "grade", "grow": 2.5}
        targets = [lg.apply_grade(a, original) for a in stills]
        current = original

        def render(grade):
            return [np.clip(lg.apply_grade(a, grade) + [0.035, 0.02, -0.01], 0, 1) for a in stills]

        for _ in range(2):
            renders = render(current)
            before = json.dumps([original, current])
            for a in stills + renders:
                a.flags.writeable = False
            result, warnings = lg.refine_grade(stills, renders, original, current)
            self.assertEqual(warnings, [])
            self.assertEqual(before, json.dumps([original, current]))
            self.assertEqual((result, warnings), lg.refine_grade(stills[::-1], renders[::-1], original, current))
            self.check(result)
            for key in ("amount", "saturation", "kind", "grow"):
                self.assertEqual(result[key], original[key])
            for wanted, old, new in zip(targets, renders, render(result)):
                self.assertLess(np.abs(wanted - new).mean(), np.abs(wanted - old).mean())
            current = result
        for wanted, first, last in zip(targets, render(original), render(current)):
            self.assertLess(np.abs(wanted - last).mean(), 0.5 * np.abs(wanted - first).mean())
        # Once the render hits the original prediction, a later pass leaves the corrected grade in place.
        self.assertEqual(lg.refine_grade(stills, targets, original, current), (current, []))

    def test_refine_brings_blended_splats_closer_to_the_predicted_light_and_color(self):
        a = colors(12000)
        b = 0.4 * a + 0.6 * colors(12000, 1)
        still = (a + b) / 2

        def render(grade):
            return (lg.apply_grade(a, grade) + lg.apply_grade(b, grade)) / 2

        wanted = ls.pixel_stats(lg.apply_grade(still, KNOWN))
        seen = render(KNOWN)
        result, _ = lg.refine_grade([still], [seen], KNOWN, KNOWN)
        self.assertLess(ls.distance(wanted, ls.pixel_stats(render(result))), ls.distance(wanted, ls.pixel_stats(seen)))

    def test_refine_does_not_recolor_the_street_for_a_few_bright_lamps(self):
        plain = colors(6000)
        target = lg.apply_grade(plain, NIGHT)
        seen = target.copy()
        seen[::100] = [1, 0.9, 0.7]
        result, _ = lg.refine_grade([plain], [seen], NIGHT, NIGHT)
        self.assertLess(np.abs(target - lg.apply_grade(plain, result)).mean(), 0.5 / 255)

    def test_refine_stays_bounded_for_extreme_and_uniform_pictures(self):
        for a in (colors(1000), np.full((1000, 3), 0.6)):
            for b in (np.ones_like(a), np.zeros_like(a), np.tile([1, 0, 0], (len(a), 1))):
                grade, _ = lg.refine_grade([a], [b], NIGHT, NIGHT)
                self.check(grade)
                self.assertLessEqual(np.diff(grade["tone"]).max(), lg.STEEPEST + 1e-9)
                for key, bound in (("tone", 0.08), *((name, 0.04) for name in lg.SHIFTS)):
                    self.assertLessEqual(np.abs(np.array(grade[key]) - NIGHT[key]).max(), bound + 1e-9)

    def test_refine_requires_aligned_finite_rgb_pixels(self):
        a = colors(100)
        for stills, renders in (([], []), ([a], []), ([a], [a[:-1]]), ([a], [a * np.nan]),
                                ([a[:0]], [a[:0]]), ([a[:, :2]], [a[:, :2]])):
            with self.assertRaises(ValueError):
                lg.refine_grade(stills, renders, NIGHT, NIGHT)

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
