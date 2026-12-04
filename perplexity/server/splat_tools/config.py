"""Paths configured by setup, independent of the MCP host's current directory."""
import json
from pathlib import Path
import os
import tempfile


CONFIG_FILE = Path(__file__).resolve().parents[1] / "local_config.json"
KEYS = ("tools_python", "tts_python", "node", "npx", "ffmpeg", "workspace", "repo")
SETUP = "Run python perplexity/setup.py."


class ConfigurationError(ValueError):
    pass


def load():
    try:
        data = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
        if not all(isinstance(data[key], str) and Path(data[key]).is_absolute() for key in KEYS):
            raise ValueError("configured paths must be absolute")
        return data
    except (OSError, KeyError, TypeError, ValueError) as exc:
        raise ConfigurationError(f"Tool paths are unavailable: {exc}") from exc


def write_json(path, value):
    path = Path(path)
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False, encoding="utf-8") as f:
        tmp = Path(f.name)
        try:
            json.dump(value, f, ensure_ascii=False, allow_nan=False)
        except BaseException:
            f.close()
            tmp.unlink(missing_ok=True)
            raise
    try:
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)
