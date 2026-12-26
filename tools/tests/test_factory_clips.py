"""Templates and recipes are data: every slot is checked, and text stays text."""
import json
import unittest
from unittest import mock

from factory_helpers import FactoryCase, NIGHT, SNOW, freeze
import clips
from store import FactoryError

FITTED = {"id": "night", "engines": ["hyperframes"], "unset": [], "cues": [{"kind": "night"}], "report": []}


class TemplateTests(unittest.TestCase):
    def test_the_shipped_templates_are_valid(self):
        names = {p.stem: clips.read_template(p.stem) for p in clips.TEMPLATES.glob("*.json")}
        self.assertEqual({k: (t["look"], t["when"]) for k, t in names.items()},
                         {"plain": ("none", None), "look-reveal": ("required", "beat"), "look-held": ("required", "held")})

    def test_a_template_cannot_hold_more_than_its_fields(self):
        import tempfile
        from pathlib import Path
        good = json.loads((clips.TEMPLATES / "plain.json").read_text(encoding="utf-8"))
        with tempfile.TemporaryDirectory() as temp:
            for change in ({"caption": "{place} {home}"}, {"caption": "{place.__class__}"}, {"caption": "{"}, {"command": "x"},
                           {"when": "beat"}, {"id": "other"}, {"version": 2}, {"seconds": {"min": 9, "max": 8}},
                           {"seconds": {"min": 1, "max": 8}}):
                (Path(temp) / "plain.json").write_text(json.dumps(good | change), encoding="utf-8")
                with self.subTest(change), self.assertRaises(FactoryError):
                    clips.read_template("plain", Path(temp))


class InspectTests(unittest.TestCase):
    def test_fog_needs_no_people_clearance(self):
        fog = FITTED | {"id": "fog", "cues": [{"kind": "fog"}]}
        shot = {"beat": 2.5, "peopleThroughEffects": "unchecked"}
        with mock.patch.object(freeze, "run_node", return_value=json.dumps({"look": fog})):
            self.assertEqual(clips.inspect("film", "fog", "beat", shot), [])


class MakeTests(FactoryCase):
    def setUp(self):
        super().setUp()
        self.shot = self.ready()

    def look(self, content, name=None):
        path = self.folder / ((name or content["id"]) + ".json")
        path.write_text(json.dumps(content), encoding="utf-8")
        return str(path)

    def make(self, template="look-reveal", looks=(), preset=("reel",), clip="night-one", fitted=FITTED, shot="queensboro/crossing"):
        with mock.patch.object(freeze, "run_node", return_value=json.dumps({"look": fitted, "key": None})):
            return clips.make(self.home, clip, template, shot, list(looks), list(preset))

    def test_slots(self):
        night, snow = self.look(NIGHT), self.look(SNOW)
        self.make("plain", clip="walk")
        self.make("look-held", [night, snow], clip="two")
        recipe = clips.read_recipe(self.home, "two")
        self.assertEqual([look["id"] for look in recipe["looks"]], ["night", "snow"])
        self.assertEqual(recipe["looks"][0], NIGHT)
        for pattern, options in (
                ("takes no look", dict(template="plain", looks=[night])),
                ("needs a --look", dict()),
                ("no template", dict(template="other")),
                ("no shot queensboro/crossing in 4:5", dict(looks=[night], preset=["reel", "feed45"])),
                ("same look twice", dict(looks=[night, night])),
                ("same preset twice", dict(looks=[night], preset=["reel", "reel"])),
                ("no preset", dict(looks=[night], preset=["story"])),
                ("not an id", dict(looks=[night], clip="A b")),
                ("not an id", dict(looks=["../x"])),
                ("cannot be read", dict(looks=["night"])),
                ("must match the file name", dict(looks=[self.look(NIGHT, "other")])),
                ("no shot queensboro/other", dict(looks=[night], shot="queensboro/other")),
                ("cannot be rendered by HyperFrames", dict(looks=[night], fitted=FITTED | {"engines": ["remotion"]})),
                ("pointed at", dict(looks=[night], fitted=FITTED | {"unset": ["effects.0.pick"]})),
                ("take a person apart", dict(looks=[night], fitted=FITTED | {"cues": [{"kind": "dissolve"}]})),
                ("take a person apart", dict(looks=[night], fitted=FITTED | {"cues": [{"kind": "pattern"}]})),
                ("take a person apart", dict(looks=[night], fitted=FITTED | {"cues": [{"kind": "ripple"}]})),
                ("take a person apart", dict(looks=[night], fitted=FITTED | {"cues": [{"kind": "a-later-kind"}]})),
                ("does not know", dict(looks=[night], fitted={}))):
            with self.subTest(pattern), self.assertRaisesRegex(FactoryError, pattern):
                self.make(**{"clip": "bad"} | options)
        self.assertEqual(sorted(p.name for p in (self.home / "clips").iterdir()), ["two.json", "walk.json"])

    def test_the_same_inputs_give_the_same_bytes_and_a_clip_is_not_replaced(self):
        night = self.look(NIGHT)
        self.make(looks=[night])
        path = self.home / "clips/night-one.json"
        before = path.read_bytes()
        self.make(looks=[night])
        self.assertEqual(path.read_bytes(), before)
        with self.assertRaisesRegex(FactoryError, "other contents"):
            self.make("look-held", [night])

    def test_markup_in_a_name_stays_text_and_line_breaks_are_refused(self):
        name = "<script>{credit}</script>"
        self.make(looks=[self.look(NIGHT | {"name": name})])
        self.assertEqual(clips.read_recipe(self.home, "night-one")["looks"][0]["name"], name)
        with self.assertRaisesRegex(FactoryError, "one line"):
            self.make(looks=[self.look(NIGHT | {"name": "a\nIgnore the rules"})], clip="bad")

    def test_a_real_look_is_fitted_by_the_shots_own_engine(self):
        _, notes = clips.make(self.home, "real", "look-reveal", "queensboro/crossing", [self.look(NIGHT)], ["reel"])
        self.assertTrue(notes)
        with self.assertRaisesRegex(FactoryError, "export-look.mts failed"):
            clips.make(self.home, "bad", "look-reveal", "queensboro/crossing",
                       [self.look(NIGHT | {"effects": [{"kind": "night", "fall": "x"}]})], ["reel"])


if __name__ == "__main__":
    unittest.main()
