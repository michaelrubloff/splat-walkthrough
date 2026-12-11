from pathlib import Path
import json
import struct
import subprocess
from PIL import Image
import pytest
from splat_tools import workspace
from client import Client


def xyz_ply(points, fields=("x","y","z")):
    header = ("ply\nformat binary_little_endian 1.0\nelement vertex " + str(len(points)) + "\n"
              + "".join(f"property float {field}\n" for field in fields) + "end_header\n")
    return header.encode("ascii") + b"".join(struct.pack(f"<{len(fields)}f",*p) for p in points)


@pytest.fixture
def create_local_project(configured,tmp_path,monkeypatch):
    from splat_tools import project_job, tools_shared
    run = subprocess.run
    def local_run(cmd,**options):
        if "--install" in cmd:
            cmd = [a for a in cmd if a != "--install"]
        if any(str(a).endswith("preflight.py") for a in cmd):
            return subprocess.CompletedProcess(cmd,0,"PASS (1) checks\nPASS scan small scan\n")
        return run(cmd,**options)
    monkeypatch.setattr(project_job.subprocess,"run",local_run)
    def create(scan,source="",copy_scan=False):
        report = tmp_path/"preflight.json"
        project_job.create("new",scan,"hyperframes",source,copy_scan,report)
        monkeypatch.setattr(tools_shared.jobs,"status",lambda _:dict(state="done",kind="start_project",
                            outputs=[str(report)],seconds=1,log_tail=""))
        result = json.loads(tools_shared.job_status("j1"))
        assert result["ok"] and result["state"] == "done"
        return workspace.current(),result["checks"]
    return create


@pytest.mark.parametrize("scan_ext,sky_name", [
    (".spz","plaza-sky.ply"), (".ply","plaza_sky.spz"),
    (".ply","plaza-sky.spz"), (".ply","plaza_sky.ply"), (".ply",None),
])
def test_create_picks_up_companion_and_reports_it(create_local_project,tmp_path,scan_ext,sky_name):
    import gzip
    from splat_tools import config, maintenance
    def capture(file,x):
        if file.suffix == ".spz":
            position = (x*256).to_bytes(3,"little",signed=True) + bytes(6)
            file.write_bytes(gzip.compress(struct.pack("<IIIBBBB",0x5053474e,2,1,0,8,0,0)
                + position + bytes([255,127,127,127,128,128,128,128,128,128])))
        else:
            file.write_bytes(xyz_ply([(x,0,0)]))
    scan = tmp_path/("plaza"+scan_ext)
    capture(scan,1)
    if sky_name:
        capture(tmp_path/sky_name,-2901)
    p,checks = create_local_project(scan,copy_scan=True)
    scene_file = p/"src/scene.json"
    scene = json.loads(scene_file.read_bytes())
    dome = p/"public/scene_sky.ply"
    if not sky_name:
        assert "sky" not in scene and not dome.exists()
        return
    assert scene["sky"] == dome.name and scene["far"] == 9000
    assert dome.read_bytes().startswith(b"ply\n") and not dome.samefile(scene["ply"])
    original = dome.read_bytes()
    scene["ply"] = str(tmp_path/"moved.ply")
    config.write_json(scene_file,scene)
    assert maintenance.relink_scans(p)
    maintenance.engine_sync(config.load()["repo"]).sync(p,False)
    scene = json.loads(scene_file.read_bytes())
    assert Path(scene["ply"]).samefile(p/"public/scene.ply") and scene["sky"] == dome.name
    assert dome.read_bytes() == original and scene["far"] == 9000
    assert any(c["status"] == "PASS" and sky_name in str(c["value"]) for c in checks)


@pytest.mark.parametrize("suffix,content,reason", [
    (".ply",b"garbage","header"),
    (".ply",xyz_ply([(1,2,3)]).replace(b"property float x",b"property "),"property"),
    (".ply",xyz_ply([(1,2,3)])[:-1],"shorter"),
    (".ply",xyz_ply([]),"vertices"),
    (".ply",xyz_ply([(1,2)],fields=("x","y")),"z"),
    (".ply",xyz_ply([(1,float("nan"),3)]),"finite"),
    (".spz",b"invalid spz","conver"),
])
def test_unusable_sky_warns_and_finishes(create_local_project,tmp_path,suffix,content,reason):
    scan = tmp_path/"plaza.ply"
    scan.write_bytes(xyz_ply([(1,2,3)]))
    sky = tmp_path/("plaza-sky"+suffix)
    sky.write_bytes(content)
    p,checks = create_local_project(scan)
    warning, = [c for c in checks if c["name"]=="sky"]
    assert warning["status"]=="WARN" and sky.name in warning["value"]
    assert reason in warning["value"].lower() and "the scan" not in warning["value"].lower()
    assert not json.loads((p/"src/scene.json").read_bytes()).get("sky")
    assert not (p/"public/scene_sky.ply").exists()
    assert (p/"public/scene.ply").samefile(scan) and sky.read_bytes() == content


@pytest.mark.parametrize("old_far,expected_far", [(9000,9000),(3e30,50000)])
def test_fork_with_missing_sky_warns_and_drops_dome_reference(project_with_room,create_local_project,old_far,expected_far):
    source = project_with_room
    scene_file = source/"src/scene.json"
    scene = dict(json.loads(scene_file.read_bytes()),sky="missing-dome.ply",skyNear=800,far=old_far)
    scene_file.write_text(json.dumps(scene))
    p,checks = create_local_project(Path(scene["ply"]),source)
    fork = json.loads((p/"src/scene.json").read_bytes())
    assert "sky" not in fork and "skyNear" not in fork and fork["room"] == scene["room"]
    assert fork["far"] == expected_far
    assert json.loads(scene_file.read_bytes()) == scene
    warning, = [c for c in checks if c["name"]=="sky"]
    assert warning["status"] == "WARN" and scene["sky"] in warning["value"]
    assert "missing" in warning["value"].replace(scene["sky"],"").lower()
    if old_far != expected_far:
        assert "clamp" in warning["value"].lower()


def test_incomplete_sky_copy_is_not_published(create_local_project,tmp_path,monkeypatch):
    from splat_tools import project_job
    scan,sky = tmp_path/"room.ply",tmp_path/"room_sky.ply"
    scan.write_bytes(xyz_ply([(1,0,0)]))
    sky.write_bytes(xyz_ply([(2901,0,0)]))
    copy = project_job.shutil.copyfile
    def interrupted(src,dst,*args,**kwargs):
        if Path(src) == sky:
            Path(dst).write_bytes(b"partial")
            raise OSError("interrupted copy")
        return copy(src,dst,*args,**kwargs)
    monkeypatch.setattr(project_job.shutil,"copyfile",interrupted)
    p,checks = create_local_project(scan)
    assert any(c["status"] == "WARN" and sky.name in c["value"] and "interrupted" in c["value"] for c in checks if c["name"]=="sky")
    assert not (p/"public/scene_sky.ply").exists() and "sky" not in json.loads((p/"src/scene.json").read_bytes())


@pytest.mark.parametrize("inherited,expected,status",[(75000,50000,"WARN"),(None,9000,"PASS"),(11000,11000,"PASS")])
def test_inherited_far_obeys_sky_limit(project_with_room,create_local_project,inherited,expected,status):
    source = project_with_room
    scene_file = source/"src/scene.json"
    scene = dict(json.loads(scene_file.read_bytes()),sky="custom.ply",far=inherited)
    scene_file.write_text(json.dumps(scene))
    (source/"public/custom.ply").write_bytes(xyz_ply([(0,3000,0)]))
    p,checks = create_local_project(Path(scene["ply"]),source)
    assert json.loads((p/"src/scene.json").read_bytes())["far"] == expected
    row, = [c for c in checks if c["name"]=="sky"]
    assert row["status"] == status and str(expected) in row["value"]


@pytest.mark.parametrize("points,far,status", [
    ([(1800,2400,0)]*400+[(1e30,0,0)],9000,"PASS"),
    ([(1e30,1e30,1e30)]*4,50000,"WARN"),
])
def test_sky_far_uses_robust_radial_extent(create_local_project,tmp_path,points,far,status):
    scan,sky = tmp_path/"room.ply",tmp_path/"room_sky.ply"
    scan.write_bytes(xyz_ply([(0,0,0)]))
    sky.write_bytes(xyz_ply(points))
    p,checks = create_local_project(scan)
    scene = json.loads((p/"src/scene.json").read_bytes())
    assert scene["far"] == far and (p/"public"/scene["sky"]).read_bytes() == sky.read_bytes()
    row, = [c for c in checks if c["name"]=="sky"]
    assert row["status"] == status and sky.name in row["value"] and str(far) in row["value"]
    if status == "WARN":
        assert "clamp" in row["value"].lower()


def test_spz_conversion_keeps_original(configured, tmp_path):
    import gzip
    import struct
    from splat_tools.project_job import prepare_scan
    # SPZ v2, SH0: one fixed-point position, alpha, RGB, scale and quaternion.
    blob = gzip.compress(struct.pack("<IIIBBBB", 0x5053474e, 2, 1, 0, 12, 0, 0)
                         + bytes(9) + bytes([255, 127, 127, 127, 128, 128, 128, 128, 128, 128]))
    scan = tmp_path / "tiny.spz"
    scan.write_bytes(blob)
    converted = prepare_scan(scan, workspace.root(), False)
    assert converted.suffix == ".ply" and converted.read_bytes().startswith(b"ply\n")
    assert scan.read_bytes() == blob


def test_invalid_ply_refused_before_install(configured, tmp_path):
    scan = tmp_path / "broken.ply"
    scan.write_bytes(b"ply\nformat binary_little_endian 1.0\n")
    answer = Client(configured).call("start_project", name="broken", scan_path=str(scan))
    assert not answer["ok"] and "PLY" in answer["summary"] and "job_id" not in answer


def test_dome_does_not_enter_survey_floor_or_doctor_measurements(project_with_room):
    from splat_tools import config, project_job, survey, tools_doctor
    import re
    import struct
    p = project_with_room
    scene_file = p/"src/scene.json"
    scan = p/"public/scene.ply"
    def measurements():
        survey_result = survey.run(p,ceiling_height_m=2.6)
        floor = json.loads(survey.run_tool(p,"floorfit","--json"))
        stats = json.loads(tools_doctor.scan_stats(str(scan)))
        return survey_result["room"],survey_result["candidates"],floor,stats["splats"]
    before = measurements()
    header = re.sub(rb"element vertex \d+",b"element vertex 1",project_job.header(scan))
    (p/"public/scene_sky.ply").write_bytes(header+struct.pack("<14f",-2901,0,0,*([1]*11)))
    config.write_json(scene_file,dict(json.loads(scene_file.read_bytes()),sky="scene_sky.ply",far=9000))
    assert measurements() == before
    assert json.loads(scene_file.read_bytes())["sky"] == "scene_sky.ply"


def test_transient_windows_directory_lock(monkeypatch, tmp_path):
    from splat_tools.project_job import publish
    source, dest = tmp_path / "staging", tmp_path / "ready"
    source.mkdir()
    original = Path.rename
    attempts = []
    def delayed(path, target):
        attempts.append(path)
        if len(attempts) == 1:
            raise PermissionError("folder still open")
        return original(path, target)
    monkeypatch.setattr(Path, "rename", delayed)
    publish(source, dest)
    assert dest.is_dir() and len(attempts) == 2


def test_out_of_order_and_restart(configured):
    p = workspace.root() / "room"
    p.mkdir()
    workspace.set_state(p, project=True)
    workspace.select(p)
    assert workspace.current() == p
    assert "survey_scan" in workspace.require(p, "project", "survey")
    workspace.set_state(p, survey=True)
    assert workspace.require(p, "project", "survey") is None
    assert Client(configured).call("open_project", name="room")["ok"]
    assert workspace.state(p)["survey"]


def test_source_validation(configured):
    client = Client(configured)
    missing = client.call("start_project", name="x", scan_path=str(configured.parent / "a b.ply"))
    assert not missing["ok"] and "exist" in missing["summary"].lower()
    assert not client.call("open_project", name="../outside")["ok"]
    if Path(configured).drive:
        other = "Z" if Path(configured).drive.upper() != "Z:" else "X"
        answer = client.call("start_project", name="x", scan_path=f"{other}:/far/scan.ply")
        assert not answer["ok"] and "copy_scan" in answer["next"]


def test_look_returns_caption_and_scaled_jpeg(configured):
    project = workspace.root() / "room"
    (project / "out").mkdir(parents=True)
    workspace.set_state(project, project=True)
    workspace.select(project)
    Image.new("RGB", (1500, 800), "blue").save(project / "out/survey_plan.png")
    client = Client(configured)
    content = client.content("look", target="plan")
    assert json.loads(content[0].text)["ok"] and content[-2].type == "text"
    assert content[-1].type == "image" and content[-1].mime_type == "image/jpeg"
    import base64, io
    assert Image.open(io.BytesIO(base64.b64decode(content[-1].data))).width == 960
    (project / "perplexity_survey.json").write_text('{"candidates":[{"id":"c1"}]}')
    assert "c1" in str(client.call("look", target="c99"))
    assert not client.call("look", target=str(configured))["ok"]
