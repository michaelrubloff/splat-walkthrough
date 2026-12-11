import ast
import json
from pathlib import Path
import shutil

import pytest
from splat_tools import script


TL = {"frames": 1200, "fps": 30, "shape": "16:9", "stops": [{"wp": 0, "arr": 0, "dep": 4},
      {"wp": 2, "arr": 20, "dep": 25}], "looks": [{"t": 18, "dur": 1, "target": "window"}]}


def line(start, end, text):
    return dict(start_s=start, end_s=end, text=text)


@pytest.fixture
def film(tmp_path):
    tools = tmp_path / "tools"
    (tools / "out").mkdir(parents=True)
    shutil.copyfile(Path(__file__).resolve().parents[2] / "core/tools/vo.py", tools / "vo.py")
    (tools / "out/timeline.json").write_text(json.dumps(TL))
    return tmp_path


def test_validation():
    assert any("40" in m for m in script.validate({"lines": [line(50, 55, "Too late.")]}, TL))
    assert any("5 words" in m for m in script.validate({"lines": [line(2, 4, "one two three four five six")]}, TL))
    assert script.validate({"lines": [line(0, 2, "Start"), line(2.1, 3, "Next")]}, TL)
    assert script.validate({"lines": [line(4, 5, " "), line(0, 2, "First")]}, TL)
    assert script.validate({"lines": [line(float("nan"), 5, "First")]}, TL)


@pytest.mark.parametrize("helper",["departure_1","turn 1"])
def test_moments_labels_turn_helpers(film,helper):
    (film/"tools/out/timeline.json").write_text(json.dumps(dict(TL,looks=[dict(target=helper,t=4,dur=3)])))
    assert any(m["what"] == "turning" for m in script.moments(film))


def test_write_narration_and_repeat_edit(film):
    speech = "Look at the window."
    data = {"voice": "af_heart", "lines": [line(2.5, 6, speech)]}
    script.write(film, data)
    data["lines"][0]["text"] = "Look at the floor."
    script.write(film, data)
    text = (film / "tools/vo.py").read_text(encoding="utf-8")
    assigns = {n.targets[0].id: n.value for n in ast.parse(text).body
               if isinstance(n, ast.Assign) and isinstance(n.targets[0], ast.Name)}
    assert ast.literal_eval(assigns["LINES"]) == [(2.5, 6.0, "Look at the floor.")]
    assert ast.literal_eval(assigns["VOICE"]) == "af_heart"
    assert "PLACEHOLDER" not in text and speech not in text
    assert json.loads((film / "tools/cues.json").read_text()) == [["Look at the floor."]]


def test_cues_fit_the_project_shape(film):
    tl = {**TL, "shape": "9:16"}
    (film / "tools/out/timeline.json").write_text(json.dumps(tl))
    words = "At the end of the long passage the pale light falls onto the floor and across the wall."
    script.write(film, {"lines": [line(4, 17, words)]})
    groups = json.loads((film / "tools/cues.json").read_text())
    assert len(groups) == 1 and " ".join(" ".join(groups[0]).split()) == words
    assert all(len(c) <= 42 and len(c.splitlines()) <= 2 and max(map(len, c.splitlines())) <= 28 for c in groups[0])


def test_moments_follow_motion_timeline(film):
    moments = script.moments(film)
    assert all(0 <= m["t0"] < m["t1"] <= 40 for m in moments)
    assert any(m["t0"] == 18 and "window" in m["what"] for m in moments)
    assert any("walk" in m["what"].lower() for m in moments)
    assert any(m["t0"] == 20 and "stop" in m["what"].lower() for m in moments)


def test_script_cannot_change_during_an_audio_job(film, configured):
    import sys
    import time
    from splat_tools import jobs, tools_sound, workspace

    p = workspace.root() / "room"
    p.mkdir()
    shutil.copytree(film / "tools", p / "tools")
    workspace.set_state(p, project=True, master=True)
    workspace.select(p)
    before = (p / "tools/vo.py").read_bytes()
    job_id = jobs.start("wait", [sys.executable, "-c", "import time;time.sleep(0.8)"], p, [])
    try:
        out = json.loads(tools_sound.submit_script({"lines": [line(1, 3, "Look here.")]}))
        assert not out["ok"] and job_id in str(out)
        assert (p / "tools/vo.py").read_bytes() == before
    finally:
        deadline = time.monotonic() + 8
        while jobs.status(job_id)["state"] == "running" and time.monotonic() < deadline:
            time.sleep(.1)
