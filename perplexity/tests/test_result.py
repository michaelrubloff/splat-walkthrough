import json
from splat_tools.result import check, result
from client import Client


def test_result_cap():
    payload = json.loads(result(True, "s", "n", checks=[check("a", "PASS")] * 400, blob="x" * 5000))
    assert len(json.dumps(payload)) <= 2000 and payload["trimmed"] and "blob" not in payload


def test_failure_retains_actionable_information():
    checks = [check("camera", "FAIL", 2, 1, "[height]", "Lower the lens.")] * 50
    payload = result(False, "Fix the camera.", "Call check_walk.", checks=checks)
    assert len(payload) <= 2000 and json.loads(payload)["checks"][0]["fix"] == "Lower the lens."


def test_long_reports_keep_orientation_relinks_and_job_id():
    warnings = [check("orientation-ambiguous", "WARN", fix="Ask about orientation."),
                check("scan relinked", "WARN", "old -> public")]
    payload = result(True, "Started.", "Call job_status with j2.",
                     [check("measurement", "PASS")] * 40 + warnings, job_id="j2")
    assert len(payload) <= 2000
    answer = json.loads(payload)
    assert answer["checks"] == warnings and answer["job_id"] == "j2"


def test_real_mcp_exception_and_log(configured):
    client = Client(configured, test_tools=True)
    assert "_raise_for_test" in client.names()
    answer = client.call("_raise_for_test")
    assert answer["ok"] is False and "boom" in answer["summary"] and answer["next"]
    assert "Traceback" not in str(answer)
    line, = (configured.parent / "workspace/runlog.jsonl").read_text().splitlines()
    assert json.loads(line)["tool"] == "_raise_for_test"


def test_missing_config_returns_setup_instruction(tmp_path):
    client = Client(tmp_path / "absent.json", test_tools=True)
    r = client.call("_raise_for_test")
    assert r["ok"] is False and "run python perplexity/setup.py" in r["next"].lower()


def test_production_lists_tools(configured):
    import shutil
    from client import SERVER
    # Exercise the production launcher without reading an installed workspace.
    folder = configured.parent / "server"
    shutil.copytree(SERVER, folder, ignore=shutil.ignore_patterns("__pycache__", "local_config.json"))
    shutil.copyfile(configured, folder / "local_config.json")
    client = Client()
    client.params.cwd = str(folder)
    assert isinstance(client.names(), list)


def test_bad_mcp_arguments_return_tool_result(configured):
    answer = Client(configured).call("start_project", name="room")
    assert not answer["ok"] and answer["next"] and "Traceback" not in str(answer)


def test_mcp_advertises_only_the_selected_entry(configured):
    with Client(configured) as client:
        initial = client.names()
        assert "how_to" in initial and "start_project" in initial and len(initial) <= 5
        assert client.call("how_to", entry="sound-stage")["ok"]
        sound = client.names()
        assert "speak_script" in sound and "submit_effects" not in sound and len(sound) <= 13
