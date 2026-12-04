import json
from pathlib import Path
import shutil
import sys

import pytest


SERVER = Path(__file__).resolve().parents[1] / "server"
sys.path.insert(0, str(SERVER))


@pytest.fixture
def configured(tmp_path, monkeypatch):
    from splat_tools import config

    path = tmp_path / "local_config.json"
    data = dict(tools_python=sys.executable, tts_python=sys.executable,
                node=shutil.which("node"), npx=shutil.which("npx"), ffmpeg=shutil.which("ffmpeg"),
                workspace=str(tmp_path / "workspace"), repo=str(SERVER.parents[1]))
    Path(data["workspace"]).mkdir()
    path.write_text(json.dumps(data), encoding="utf-8")
    monkeypatch.setattr(config, "CONFIG_FILE", path)
    return path
