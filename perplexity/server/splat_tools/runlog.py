import json
from pathlib import Path
import time

from . import config


def write(project_dir, tool, args, result_text, seconds):
    path = (Path(project_dir) / "perplexity_runlog.jsonl" if project_dir
            else Path(config.load()["workspace"]) / "runlog.jsonl")
    path.parent.mkdir(parents=True, exist_ok=True)
    record = dict(time=time.time(), tool=tool, args=args, result=json.loads(result_text), seconds=round(seconds, 3))
    with path.open("a", encoding="utf-8") as f:
        f.write(json.dumps(record, ensure_ascii=False) + "\n")
