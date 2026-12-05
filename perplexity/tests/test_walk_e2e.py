import hashlib
import json
from pathlib import Path
import subprocess
import time

import pytest
from client import Client, SERVER


PUBLIC_ROOM_PLAN = {
    "names": {"c1": "Piano and bench", "c5": "Window above the piano"},
    "plan": {
        "viewer": "a first-time visitor",
        "promise": "Show where to sit and play the piano in the window light.",
        "length_s": 16, "start": "centre", "end": "c5",
        "stops": [{"subject": "c1", "pause_s": 3}, {"subject": "c5", "pause_s": 3}],
    },
}


def test_skill_length():
    for path in (SERVER.parent/"skills").glob("*/SKILL.md"):
        assert len(path.read_text(encoding="utf-8").split())<=1500,path


def test_walk_tools_registered(configured):
    with Client(configured) as client:
        assert client.call("how_to", entry="walk-director")["ok"]
        assert {"survey_scan","name_subjects","submit_walk_plan","check_walk","render_preview","render_master",
                "check_video","walk_summary"} <= set(client.names())
    assert (SERVER.parent/"skills/walk-director/SKILL.md").is_file()


@pytest.mark.gpu
def test_real_walk(configured, request):
    scan = Path(request.config.getoption("--walk-scan") or SERVER.parent/".local/public-room.ply")
    chosen = request.config.getoption("--walk-plan")
    if not scan.is_file():
        pytest.skip("Supply --walk-scan for hardware acceptance.")
    if chosen:
        fixed = json.loads(Path(chosen).read_text(encoding="utf-8"))
    else:
        with scan.open("rb") as f:
            digest = hashlib.file_digest(f, "sha256").hexdigest()
        if digest != "addd2a83c0b287fa4802e83458a54316bc33f488426e482606e37d39dc037714":
            pytest.fail("This scan needs a matching --walk-plan JSON with names and plan.")
        fixed = PUBLIC_ROOM_PLAN
    calls = []
    with Client(configured) as client:
        def call(tool, **kwargs):
            calls.append(tool)
            answer = client.call(tool,**kwargs)
            assert answer["ok"],answer
            return answer
        def job(tool, **kwargs):
            started = call(tool,**kwargs)
            deadline = time.monotonic()+1800
            while time.monotonic()<deadline:
                answer = call("job_status",job_id=started["job_id"])
                if answer["state"]!="running":
                    assert answer["state"]=="done" and not any(c["status"]=="FAIL" for c in answer["checks"]),answer
                    return answer
                time.sleep(2)
            pytest.fail(f"{tool} exceeded 30 minutes")
        call("how_to", entry="walk-director")
        job("start_project", name="film",scan_path=str(Path(scan).resolve(strict=True)))
        job("survey_scan",ceiling_height_m=2.6)
        project = configured.parent/"workspace/film"
        data = json.loads((project/"perplexity_survey.json").read_text(encoding="utf-8"))
        for target in ["plan",*(s["id"] for s in data["candidates"])]:
            calls.append("look")
            assert client.content("look",target=target)[-1].type=="image"
        call("name_subjects",names=fixed["names"])
        job("submit_walk_plan",plan=fixed["plan"])
        job("check_walk")
        job("render_preview")
        calls.append("look")
        assert client.content("look",target="sheet")[-1].type=="image"
        job("render_master")
        summary = call("walk_summary")
        master = Path(summary["master"])
        assert master.is_file() and master.parent==project/"out"
        job("check_video",path=str(master))
        output = subprocess.check_output(["ffprobe","-v","error","-select_streams","v:0","-show_entries",
            "stream=width,height,nb_frames","-of","json",master])
        stream, = json.loads(output)["streams"]
        assert (stream["width"],stream["height"])==(1920,1080)
        timeline = json.loads((project/"tools/out/timeline.json").read_text(encoding="utf-8"))
        assert int(stream["nb_frames"]) == timeline["frames"]
    records = []
    for file in (configured.parent/"workspace/runlog.jsonl",project/"perplexity_runlog.jsonl"):
        if file.is_file():
            records.extend(json.loads(line)["tool"] for line in file.read_text(encoding="utf-8").splitlines())
    assert sorted(calls)==sorted(records)
