"""GPU acceptance using the open blocked sample and its master. Pass a config path to run directly."""
import json
import os
from pathlib import Path
import shutil
import sys
import time

import pytest

SERVER = Path(__file__).resolve().parents[1] / "server"
sys.path.insert(0, str(SERVER))
from client import Client
from splat_tools import config, workspace


def finish(client, tool):
    first = client.call(tool)
    assert first["ok"], first
    deadline = time.monotonic() + 1200
    while time.monotonic() < deadline:
        answer = client.call("job_status", job_id=first["job_id"])
        if answer.get("state") != "running":
            assert answer["ok"] and answer.get("state") == "done", answer
            return answer
        time.sleep(1)
    pytest.fail(f"{tool} did not finish")


@pytest.mark.gpu
@pytest.mark.parametrize("narrated", [True, False], ids=["local-voice", "bed-only"])
def test_finished_sample_mix(tmp_path, narrated):
    if not config.CONFIG_FILE.exists():
        pytest.skip("Run this GPU test with the setup config and a finished sample project.")
    cfg = config.load()
    sample = workspace.current()
    assert sample and (sample / "tools/out/timeline.json").is_file(), "Open the finished sample first."
    root = tmp_path / "projects"
    p = root / "sound"
    (p / "public").mkdir(parents=True)
    (p / "out").mkdir()
    (p / "tools/out").mkdir(parents=True)
    for f in (sample / "tools").glob("*"):
        if f.is_file():
            shutil.copy2(f, p / "tools" / f.name)
    shutil.copytree(sample / "src", p / "src")
    shutil.copyfile(sample / "tools/out/timeline.json", p / "tools/out/timeline.json")
    master = max((sample / "out").glob("*master_v*.mp4"), key=lambda f: f.stat().st_mtime_ns)
    shutil.copyfile(master, p / "out/sound_master_v1.mp4")
    (p / "perplexity_state.json").write_text('{"project":true,"walk_checks":true,"master":true}')
    (root / "current.txt").write_text("sound")
    model_source = sample / "tts/models"
    if not model_source.is_dir():
        model_source = Path(cfg["workspace"]) / "models"
    if narrated:
        assert model_source.is_dir(), "Install the local Kokoro and Whisper models first."
        shutil.copytree(model_source, root / "models", copy_function=os.link)
    test_config = tmp_path / "config.json"
    test_config.write_text(json.dumps({**cfg, "workspace": str(root)}))
    with Client(test_config) as client:
        assert client.call("walk_moments")["ok"]
        if narrated:
            assert client.call("submit_script", script={"lines":[{"start_s":1.0,"end_s":4.0,"text":"Look at the light."}]})["ok"]
            voice = finish(client, "speak_script")
            assert not [c for c in voice["checks"] if c["status"] == "FAIL"]
        assert client.call("submit_sound_sheet", sheet={"surfaces":[{"from_s":0,"surface":"wood"}],"room":"small-soft"})["ok"]
        finish(client, "build_bed")
        mixed = finish(client, "mix")
        assert not [c for c in mixed["checks"] if c["status"] == "FAIL"]
        summary = client.call("sound_summary")
        assert summary["ok"] and (p / "out/sound_v1.mp4").is_file()
        if narrated:
            assert (p / "out/sound_vo.srt").is_file() and (p / "out/sound_v1_subs_share.mp4").is_file()
        else:
            assert (p / "out/sound_v1_share.mp4").is_file()


if __name__ == "__main__":
    config.CONFIG_FILE = Path(sys.argv.pop(1)).resolve()
    raise SystemExit(pytest.main([__file__, *sys.argv[1:]]))
