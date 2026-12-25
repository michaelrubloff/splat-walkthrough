"""The tests' own USD reader: it must accept good text and refuse each kind of bad text at the right line."""
import unittest

import usda_strict as usda

GOOD = '''#usda 1.0
(
    defaultPrim = "Place"
    doc = "A \\"quoted\\" caf\u00e9 \\\\"
    metersPerUnit = 1
    upAxis = "Y"
)

def Xform "Place"
{
    matrix4d xformOp:transform = ( (0, 0, -1, 0), (0, 1, 0, 0), (1, 0, 0, 0), (10, 0, 20, 1) )
    uniform token[] xformOpOrder = ["xformOp:transform"]

    def Cube "bench"
    {
        float3[] extent = [(-0.5, -0.5, -0.5), (0.5, 0.5, 0.5)]
        color3f[] primvars:displayColor = [(0.1, 0.2, 1e-3)]
        double size = 1
        custom int splat:number = 3
        custom string splat:name = "bench"
        double3 xformOp:translate = (1, 2, 3)
        float xformOp:rotateY = 90
        float3 xformOp:scale = (4, 6, 2)
        uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:rotateY", "xformOp:scale"]
    }
}
'''


class StrictReader(unittest.TestCase):
    def test_good_text(self):
        stage = usda.parse(GOOD.encode())
        self.assertEqual(stage.layer["doc"], 'A "quoted" caf\u00e9 \\')
        bench, = stage.prims("Cube")
        self.assertEqual((bench.name, bench.parent.name), ("bench", "Place"))
        self.assertEqual(bench.attrs["splat:number"], 3)

    def test_corners_worked_out_by_hand(self):
        bench, = usda.parse(GOOD).prims("Cube")
        # The box is 4 x 6 x 2. A quarter turn takes its +X side to -Z: x spans 1 +- 1, y 2 +- 3, z 3 +- 2.
        # The parent takes local X to -Z and local Z to +X, then adds (10, 0, 20): x = 10 + z, z = 20 - x.
        want = sorted((x, y, z) for x in (11, 15) for y in (-1, 5) for z in (18, 20))
        got = sorted(tuple(round(v, 9) + 0. for v in c) for c in usda.corners(bench))
        self.assertEqual(got, want)
        # A corner, not only the set: a wrong sign of the turn would swap these two.
        far = usda.corners(bench)[-1]  # local (+.5, +.5, +.5) -> (1 + 1, 2 + 3, 3 - 2) -> (11, 5, 18)
        for a, b in zip(far, (11, 5, 18)):
            self.assertAlmostEqual(a, b)

    def test_bad_text_is_refused_at_its_line(self):
        cases = [
            ("first line", "#usda 1.0", "#usda 2.0", 1),
            ("no default prim", 'defaultPrim = "Place"', 'defaultPrim = "Other"', 27),
            ("up axis", 'upAxis = "Y"', 'upAxis = "X"', 6),
            ("zero meters", "metersPerUnit = 1", "metersPerUnit = 0", 5),
            ("infinity", "metersPerUnit = 1", "metersPerUnit = inf", 5),
            ("too large", "metersPerUnit = 1", "metersPerUnit = 1e999", 5),
            ("four numbers", "(1, 2, 3)", "(1, 2, 3, 4)", 21),
            ("a comma too many", "(1, 2, 3)", "(1, 2, 3,)", 21),
            ("an int with a point", "splat:number = 3", "splat:number = 3.5", 19),
            ("unescaped quote", 'splat:name = "bench"', 'splat:name = "be"nch"', 20),
            ("raw line break", 'splat:name = "bench"', 'splat:name = "be\nnch"', 20),
            ("unknown escape", 'splat:name = "bench"', 'splat:name = "be\\qnch"', 20),
            ("digit first", 'def Cube "bench"', 'def Cube "1bench"', 14),
            ("unknown prim", 'def Cube "bench"', 'def Ball "bench"', 14),
            ("missing op", "        float xformOp:rotateY = 90\n", "", 24),
            ("unlisted op", '"xformOp:rotateY", ', "", 25),
            ("not custom", "custom int splat:number", "int splat:number", 19),
            ("wrong type", "double size = 1", "float size = 1", 18),
            ("repeated attribute", "double size = 1", "double size = 1\n        double size = 1", 19),
            ("comment", "double size = 1", "double size = 1 # one", 18),
            ("missing brace", "    }\n}\n", "    }\n", 26),
            ("extra brace", "    }\n}\n", "    }\n}\n}\n", 27),
        ]
        for name, old, new, line in cases:
            with self.subTest(name):
                self.assertEqual(GOOD.count(old), 1)
                with self.assertRaises(usda.UsdaError) as caught:
                    usda.parse(GOOD.replace(old, new))
                self.assertEqual(caught.exception.line, line, str(caught.exception))

    def test_repeated_prim(self):
        start = GOOD.index('    def Cube "bench"')
        box = GOOD[start:GOOD.rindex("}")]
        with self.assertRaisesRegex(usda.UsdaError, "line 26: prim bench appears twice"):
            usda.parse(GOOD[:start] + box + box + "}\n")
        usda.parse(GOOD[:start] + box + box.replace('"bench"\n    {', '"other"\n    {') + "}\n")

    def test_a_byte_order_mark_is_refused(self):
        with self.assertRaises(usda.UsdaError):
            usda.parse(b"\xef\xbb\xbf" + GOOD.encode())


if __name__ == "__main__":
    unittest.main()
