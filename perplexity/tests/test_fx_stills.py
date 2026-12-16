import base64
import io

import numpy as np
from PIL import Image
import pytest

from splat_tools import config, tools_fx, tools_shared


def fake_stills(monkeypatch, changed):
    """Fake the track export, the effect windows and the still renders.

    Two effects: snow at 1-4 s (frames 30, 60, 120) and night at 6-9 s (frames 180, 210, 270).
    `changed[frame]` is how many pixels that frame's effect-on still differs from its effect-off still."""
    track = {"fps": 30, "frameCount": 301, "frames": [{}] * 301}

    def run(project, cmd, timeout=3600):
        joined = " ".join(map(str, cmd))
        if "export-track" in joined:
            config.write_json(project / "tools/out/track.json", track)
            return ""
        if "fxcheck" in joined:
            return "snow at work 1.0-4.0 s\nnight at work 6.0-9.0 s\n"
        raise AssertionError(f"unexpected command: {joined}")

    def still_batch(project, track, indices, debug, folder):
        folder.mkdir(parents=True, exist_ok=True)
        stills = {}
        for i in indices:
            image = Image.new("RGB", (20, 10), "black")
            if debug == "":
                for n in range(changed.get(i, 0)):
                    image.putpixel((n % 20, n // 20), (255, 255, 255))
            stills[i] = folder / f"{i:06}.png"
            image.save(stills[i])
        return stills

    monkeypatch.setattr(tools_fx, "run", run)
    monkeypatch.setattr(tools_fx, "still_batch", still_batch)


def white(path):
    with Image.open(path) as image:
        return int(np.all(np.asarray(image.convert("RGB")) == 255, axis=2).sum())


def test_effect_stills_name_the_still_to_look_at(configured, tmp_path, monkeypatch):
    project = (tmp_path / "proj").resolve()
    (project / "tools/out").mkdir(parents=True)
    fake_stills(monkeypatch, {60: 5, 210: 40, 270: 12})
    answer = tools_fx.render_stills(project)
    assert answer["ok"]
    # Effect 2 changed the most pixels: the next step names it as a look target the tool accepts.
    assert answer["next"] == "Call look with effect 2, then call render_master."
    assert white(project / "out/fx_stills/effect_2.png") == 40
    assert white(project / "out/fx_stills/effect_1.png") == 5


def test_look_takes_an_effect_number(tmp_path):
    project = tmp_path.resolve()
    stills = project / "out/fx_stills"
    stills.mkdir(parents=True)
    Image.new("RGB", (18, 11), "red").save(stills / "effect_1.png")
    blocks = tools_shared.images(project, ["effect 1"])
    with Image.open(io.BytesIO(base64.b64decode(blocks[-1].data))) as image:
        pixel = image.convert("RGB").getpixel((0, 0))
        assert image.size == (18, 11) and isinstance(pixel, tuple) and pixel[0] > 240
    with pytest.raises(ValueError, match="effect <n>"):
        tools_shared.images(project, ["effect 3"])


def test_look_offers_effect_numbers_only_when_stills_exist(tmp_path):
    with pytest.raises(ValueError) as refused:
        tools_shared.images(tmp_path.resolve(), ["effect 1"])
    assert "effect <n>" not in str(refused.value)
