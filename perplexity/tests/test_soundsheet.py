import json
from pathlib import Path
import shutil

import pytest
from splat_tools import soundsheet


@pytest.fixture
def film(tmp_path):
    p = tmp_path / "tools"
    (p / "out").mkdir(parents=True)
    shutil.copyfile(Path(__file__).resolve().parents[2] / "core/tools/audio.py", p / "audio.py")
    (p / "out/timeline.json").write_text('{"fps":30,"frames":300}')
    return tmp_path


def test_invalid_surface_lists_actual_names_without_edit(film):
    f = film / "tools/audio.py"
    before = f.read_bytes()
    with pytest.raises(soundsheet.Invalid, match="wood|tile"):
        soundsheet.write(film, {"surfaces": [{"from_s": 0, "surface": "lava"}], "room": "hall"})
    assert f.read_bytes() == before


def test_settings_change_per_step_and_room(film):
    soundsheet.write(film, {"surfaces": [{"from_s": 0, "surface":"carpet"}, {"from_s": 4, "surface": "tile"}], "room":"small-soft"})
    soundsheet.write(film, {"surfaces": [{"from_s": 0, "surface":"wood"}], "room":"outdoor"})
    text = (film / "tools/audio.py").read_text(encoding="utf-8")
    compile(text, "audio.py", "exec")
    assert "wood" in text
    state = json.loads((film / "perplexity_sound_sheet.json").read_text())
    assert state["surfaces"] == [{"from_s": 0, "surface": "wood"}] and state["room"] == "outdoor"


def test_invalid_schedule(film):
    for schedule in ([{"from_s": 1, "surface": "wood"}], [{"from_s":0,"surface":"carpet"},{"from_s": 15, "surface": "wood"}]):
        with pytest.raises(soundsheet.Invalid):
            soundsheet.write(film, {"surfaces": schedule, "room":"hall"})


def test_portal_project_uses_selected_surface_in_each_place(film):
    (film / "src").mkdir()
    (film / "src/scene.json").write_text('{"places":[{"name":"street"}]}')
    shutil.copyfile(Path(__file__).resolve().parents[2] / "core/tools/audio_places.py", film / "tools/audio_places.py")
    choice = {"surfaces": [{"from_s":0, "surface":"wood"}, {"from_s":4, "surface":"tile"}], "room":"hall"}
    soundsheet.write(film, choice)
    soundsheet.write(film, choice)
    # Exercise the generated selection without loading the independent signal synthesis engine.
    import ast
    tree = ast.parse((film / "tools/audio_places.py").read_text(encoding="utf-8"))
    start = next(i for i, node in enumerate(tree.body) if isinstance(node, ast.Assign)
                 and isinstance(node.targets[0], ast.Name) and node.targets[0].id == "SOUND_STAGE_SURFACES")
    room = {"first": {}, "street": {}}
    globals_ = {"PLACES": room, "SURF": {}, "ROOM": {}}
    exec(compile(ast.Module(body=tree.body[start:-1], type_ignores=[]), "selection", "exec"), globals_)
    for place in room.values():
        assert place["surface"]({"t":2}) == "wood" and place["surface"]({"t":8}) == "tile"
        assert place["acoustic"]["ir"]["rt_lo"] == 1.5
