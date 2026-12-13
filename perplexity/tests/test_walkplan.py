import json
import math
import re
from pathlib import Path
import pytest
import numpy as np
from splat_tools import proc, walkplan


@pytest.fixture
def street(configured, tmp_path, monkeypatch):
    """Straight street. The first sign faces away from the exit, the second is sideways."""
    project = tmp_path / "street"
    (project / "src").mkdir(parents=True)
    out = project / "tools/out"
    out.mkdir(parents=True)
    candidates = [
        dict(id="c1", u=-2, v=.2, y=1.65, stand_uv=[0, 0]),
        dict(id="c2", u=12, v=2, y=1.65, stand_uv=[12, 0]),
        dict(id="c3", u=11, v=2, y=1.65, stand_uv=[11, 0]),
        dict(id="c4", u=10, v=2, y=1.65, stand_uv=[11.5, 0]),
    ]
    (project / "perplexity_survey.json").write_text(json.dumps(dict(room={}, candidates=candidates)))
    monkeypatch.setattr(walkplan, "_route", lambda p, a, b, room: [] if a == b else [b])
    monkeypatch.setattr(walkplan.survey, "standoff", lambda p, subject, *_: subject["stand_uv"])

    def export(cmd, p, timeout):
        source = (p / "src/blocking.ts").read_text()
        def declaration(name):
            value = re.search(rf"export const {name}\b[^=]*=\s*([^;]+)", source)[1]
            if name == "PATH":
                value = re.sub(r'wpPlace\("[^"]+", ([^,]+), ([^,]+), \{',r'{"u":\1,"v":\2,',value).replace("})","}")
            return json.loads(value)
        path = declaration("PATH")
        looks = declaration("LOOKS")
        stops = []
        t = 0
        for i, point in enumerate(path):
            if i:
                t += abs(point["u"] - path[i-1]["u"]) / point["speed"]
            if "dwell" in point:
                stops.append(dict(arr=t, dep=t + point["dwell"], wp=i))
                t += point["dwell"]
        keys = []
        for look in looks:
            anchor, i = look["a"]
            name = look["target"]
            duration = {"c1": .8, "c2": 5.4, "path": 5.6}.get(name, 7.2)
            keys.append(dict(t=stops[i][anchor]+look["o"], target=name,
                             dur=max(look["dur"], duration), angDeg=duration*16))
        (out / "timeline.json").write_text(json.dumps(dict(durationS=t, looks=keys, stops=stops)))
        return proc.ProcResult(0, "", 0)

    monkeypatch.setattr(proc, "run", export)
    plan = dict(viewer="visitor", promise="Read both signs", length_s=40, start="c1", end="c2",
                stops=[dict(subject="c1", pause_s=3), dict(subject="c2", pause_s=3)])
    return project, plan


@pytest.mark.parametrize("side", [-1, 1])
def test_about_face_uses_shorter_side_while_standing(street, side):
    project, plan = street
    survey = project / "perplexity_survey.json"
    scene = json.loads(survey.read_text())
    scene["candidates"][0]["v"] *= side
    survey.write_text(json.dumps(scene))
    result = walkplan.write(project, plan)
    timeline = json.loads((project / "tools/out/timeline.json").read_text())
    helper, = [k for k in timeline["looks"] if k["target"] not in {"c1", "c2", "path"}]
    source = (project / "src/blocking.ts").read_text()
    coordinates = re.search(rf'"{helper["target"]}": at\(([^)]+)\)', source)[1]
    u, v, y = map(float, coordinates.split(","))
    assert side*v > 0 and abs(u) < .2*abs(v) and 2 <= math.hypot(u,v) <= 6 and 1.6 <= y <= 1.75
    assert helper["t"] >= 1.6 + 3 - .01
    assert helper["t"] + helper["dur"] + .5 < timeline["stops"][0]["dep"] - .01
    assert helper["target"].startswith("turn ")
    assert any("c1" in change for change in result["adjustments"])
    assert len(json.loads((project / "perplexity_survey.json").read_text())["candidates"]) == 4


def test_final_pause_reserves_measured_settle(street):
    project, plan = street
    result = walkplan.write(project, plan)
    timeline = json.loads((project / "tools/out/timeline.json").read_text())
    final = timeline["looks"][-1]
    assert final["t"] + final["dur"] + .99 <= timeline["stops"][-1]["dep"]
    assert abs(result["length_s"] - 40) < 1.4


def test_final_view_is_held_when_another_end_name_shares_the_stand(street):
    project, plan = street
    scene = json.loads((project / "perplexity_survey.json").read_text())
    scene["candidates"][2]["stand_uv"] = scene["candidates"][1]["stand_uv"]
    _,looks,_,_ = walkplan._itinerary(project,dict(plan,end="c3"),scene,None,False)
    assert looks[-1]["target"] == "c2" and looks[-1]["a"][0] == "arr"


def test_long_grid_leg_keeps_corners_and_drops_redundant_samples(street, monkeypatch):
    project, plan = street
    scene = json.loads((project / "perplexity_survey.json").read_text())
    grid = [[.6*i, 0] for i in range(1, 16)] + [[10, 1], [11, 1], [12, 0]]
    monkeypatch.setattr(walkplan, "_route", lambda p, a, b, room: [] if a == b else list(grid))
    path, *_ = walkplan._itinerary(project, plan, scene, None, False)
    points = [[p["u"], p["v"]] for p in path]
    assert len([p for p in points if p[0] < 8]) <= 6
    assert all(corner in points for corner in [[0, 0], [9, 0], [10, 1], [11, 1], [12, 0]])
    template = (Path(walkplan.config.load()["repo"])/"core/src/blocking.ts").read_text(encoding="utf-8")
    source = walkplan._blocking(template, path, [], [], {}, .8, [], None)
    waypoints = json.loads(re.search(r"export const PATH[^=]*=\s*([^;]+)", source)[1])
    assert waypoints[1]["speed"] == .8
    assert waypoints[-1]["speed"] < waypoints[1]["speed"]


def test_optional_walk_in_avoids_doubling_back_through_the_first_stop(street, monkeypatch):
    project, plan = street
    scene = json.loads((project / "perplexity_survey.json").read_text())
    monkeypatch.setattr(walkplan.survey, "standoff", lambda *args: [4, 0])
    path, *_ = walkplan._itinerary(project, plan, scene, None)
    assert [path[0]["u"], path[0]["v"]] == [0, 0]
    monkeypatch.setattr(walkplan.survey, "standoff", lambda *args: [-4, 0])
    path, *_ = walkplan._itinerary(project, plan, scene, None)
    assert [path[0]["u"], path[0]["v"]] == [-4, 0]


@pytest.mark.parametrize("target,boundary_speed", [(50.7,.377), (55,.8)])
def test_fit_accepts_quantized_export_on_either_side_of_target(street, monkeypatch, target, boundary_speed):
    project, plan = street
    original = proc.run
    speeds = []
    def export(cmd,p,timeout):
        result = original(cmd,p,timeout)
        timeline = p/"tools/out/timeline.json"
        data = json.loads(timeline.read_text())
        speed = float(re.search(r"BASE_SPEED[^=]*= ([\d.]+)", (p/"src/blocking.ts").read_text())[1])
        speeds.append(speed)
        # The export clock has fixed braking overhead and cruise speed is quantized.
        # At the boundary one speed tick leaves 30 ms of unavoidable overshoot.
        data["durationS"] = target+.030 + 12/speed-12/boundary_speed
        delay = data["durationS"]-data["stops"][-1]["dep"]
        for key in data["looks"]:
            if key["t"] >= data["stops"][-1]["arr"]:
                key["t"] += delay
        data["stops"][-1]["arr"] += delay
        data["stops"][-1]["dep"] = data["durationS"]
        timeline.write_text(json.dumps(data))
        return result
    monkeypatch.setattr(proc,"run",export)
    result = walkplan.write(project,dict(plan,length_s=target))
    assert abs(result["length_s"]-target) <= max(.15,.035*target)
    assert len(speeds) < 16


@pytest.mark.parametrize("near,far,long_turn", [(4.8,5,False),(2.1,2.3,False),(1.4,4,True)])
def test_long_bisector_requires_a_short_view_and_clear_gain(tmp_path,monkeypatch,near,far,long_turn):
    space = walkplan._TurnSpace(tmp_path)
    monkeypatch.setattr(space,"sight",lambda stand,heading: near if math.sin(heading)>0 else far)
    subjects = {}
    key,seconds = space.helper(subjects,dict(u=0,v=0),0,math.radians(130),1.65)
    assert (subjects[key]["v"] < 0) == long_turn
    assert seconds == pytest.approx(1.875*(115 if long_turn else 65)/27)


def test_corridor_turn_uses_open_side_and_stops_before_wall(street):
    project, plan = street
    (project/"src/scene.json").write_text(json.dumps(dict(room=dict(C=[4,5], A=[0,1], N=[-1,0]))))
    clear = np.ones((200,200))
    clear[:, :38] = 0  # +V wall just 0.2 m away; -V wall at 3 m.
    clear[:, 70:] = 0
    np.savez(project/"tools/out/clearance.npz",clear=clear,X0=0.,Z0=0.,RES=.1)
    walkplan.write(project,plan)
    source = (project/"src/blocking.ts").read_text()
    coords = re.search(r'"(?:turn [^"]+|departure_0)": at\(([^)]+)\)',source)[1]
    u,v,y = map(float,coords.split(","))
    assert -3.05 < v < -2.5 and abs(u) < .5


def test_grid_bend_has_close_neighbours_on_both_sides(street,monkeypatch):
    project,plan = street
    scene = json.loads((project/"perplexity_survey.json").read_text())
    grid = [[.6*i,0] for i in range(1,11)] + [[6,.6*i] for i in range(1,11)]
    monkeypatch.setattr(walkplan,"_route",lambda p,a,b,r: [] if a == b else list(grid))
    path,*_ = walkplan._itinerary(project,plan,scene,None,False)
    points = [(q["u"],q["v"]) for q in path]
    corner = points.index((6,0))
    assert max(math.dist(points[corner],points[i]) for i in (corner-1,corner+1)) <= .51


@pytest.mark.parametrize("shared,ring",[(False,False),(True,False),(True,True)])
def test_large_arrival_is_split_and_settled(street,monkeypatch,shared,ring):
    project,plan = street
    scene = json.loads((project/"perplexity_survey.json").read_text())
    scene["candidates"][0].update(u=2,v=0)
    scene["candidates"][1].update(u=-2 if shared else 10,v=.01,stand_uv=[0,0] if shared else [12,0])
    (project/"perplexity_survey.json").write_text(json.dumps(scene))
    (project/"src/scene.json").write_text(json.dumps(dict(room=dict(C=[0,0],A=[1,0],N=[0,1]))))
    original = proc.run
    def export(cmd,p,timeout):
        result = original(cmd,p,timeout)
        f = p/"tools/out/timeline.json"
        data = json.loads(f.read_text())
        for j,key in enumerate(data["looks"]):
            if key["target"] == "c2" and not data["looks"][j-1]["target"].startswith("turn "):
                key.update(angDeg=179,dur=8)
        data.update(fps=1,perFrame=[dict(yaw=0,base=.5)]*(math.ceil(data["durationS"])+1))
        f.write_text(json.dumps(data))
        return result
    monkeypatch.setattr(proc,"run",export)
    portal = dict(open_at_stop=2,place="studio",approach=[1,0],ring=[1.5,0],exit=[2,0],far_stop=[4,0],
                  keys=[dict(ignite=dict(a=["arr",0],o=4.6),close=dict(a=["dep",1],o=-.6))]) if ring else None
    walkplan.write(project,dict(plan,length_s=85,end="c3" if shared else "c2"),portals=portal)
    data = json.loads((project/"tools/out/timeline.json").read_text())
    j = next(i for i,k in enumerate(data["looks"]) if k["target"] == "c2")
    helper = data["looks"][j-1]
    assert helper["target"].startswith("turn ")
    assert helper["t"]+helper["dur"]+.49 <= data["looks"][j]["t"]
    stop = data["stops"][0 if shared else 1]
    assert stop["arr"] <= helper["t"] and data["looks"][j]["t"]+data["looks"][j]["dur"]+.99 <= stop["dep"]
    if ring:
        record = json.loads((project/"perplexity_plan.json").read_bytes())
        ignite = record["portals"]["keys"][0]["ignite"]
        assert stop["arr"]+ignite["o"] == pytest.approx(data["looks"][j]["t"])
        source = (project/"src/blocking.ts").read_text()
        assert json.loads(re.search(r"export const PORTAL_KEYS[^=]*=\s*([^;]+)",source)[1])[0]["ignite"] == ignite


def test_portal_refusal_names_other_place(street):
    project,plan = street
    scene = json.loads((project/"perplexity_survey.json").read_text())
    path = [dict(u=0,v=0),dict(u=2,v=0,place="studio")]
    tl = dict(durationS=75,stops=[dict(wp=0,arr=0,dep=3),dict(wp=1,arr=70,dep=75)])
    message = str(walkplan._too_long(plan,scene,tl,path,[],.8,[3,5]))
    assert "studio" in message and "Nearest surveyed" not in message


def test_truncated_portal_leg_estimate_is_independent_of_room_origins(street):
    project,plan = street
    scene = json.loads((project/"perplexity_survey.json").read_bytes())
    def refusal(origin):
        path = [dict(u=0,v=0), dict(u=8,v=0), dict(u=origin+.3,v=0,place="studio"),
                dict(u=origin+4,v=0,place="studio")]
        tl = dict(durationS=180,stops=[dict(wp=0,arr=0,dep=3),dict(wp=3)])
        return str(walkplan._too_long(plan,scene,tl,path,[],.8,[3,5],dict(place="studio",landing=[origin,0])))
    assert refusal(200) == refusal(-900)


def test_short_film_names_leg_minimum_and_neighbours(street):
    project, plan = street
    blocking = project / "src/blocking.ts"
    blocking.write_bytes(b"previous walk")
    with pytest.raises(walkplan.TooLong) as refusal:
        walkplan.write(project, dict(plan, length_s=15))
    message = str(refusal.value)
    assert blocking.read_bytes() == b"previous walk"
    assert not (project / "tools/out/timeline.json").exists()
    assert re.search(r"c1.*c2.*15.0 s", message)
    assert message.index("c3") < message.index("c4")
    minimum = int(re.search(r"length_s (\d+)", message)[1])
    assert 30 <= minimum <= 35
    walkplan.write(project, dict(plan, length_s=minimum))


def test_truncated_route_distinguishes_the_export_limit_from_the_route_time(street):
    project, plan = street
    scene = json.loads((project / "perplexity_survey.json").read_text())
    path = [dict(u=0, v=0), dict(u=160, v=0)]
    timeline = dict(durationS=180, stops=[dict(wp=0, arr=0, dep=3), dict(wp=1)])
    message = str(walkplan._too_long(plan,scene,timeline,path,[],.8,[3,3]))
    assert "export" in message and "180" in message and "120" in message
    assert "estimat" in message.lower() and "measures 180" not in message


def test_unknown_subject_lists_choices():
    scene = {"candidates":[{"id":"c1","name":"cabinet"},{"id":"c3","name":"blue panel"}]}
    plan = {"promise":"See the panel.","viewer":"visitor","length_s":40,"start":"centre","end":"c1",
            "stops":[{"subject":"c99","pause_s":2}]}
    assert any("c99" in m and "c1" in m and "cabinet" in m for m in walkplan.validate(plan,scene))


@pytest.mark.node
def test_real_export_shared_about_face_and_aim_sample(surveyed_project,monkeypatch):
    p = surveyed_project
    scene = json.loads((p/"perplexity_survey.json").read_bytes())
    scene["candidates"] = [dict(id="c1",u=2,v=.1,y=1.65,stand_uv=[0,0]),
                           dict(id="c2",u=-2,v=.1,y=1.65,stand_uv=[0,0]),
                           dict(id="c3",u=-2,v=.5,y=1.65,stand_uv=[-1.5,0])]
    (p/"perplexity_survey.json").write_text(json.dumps(scene))
    monkeypatch.setattr(walkplan.survey,"standoff",lambda p,s,*_:s["stand_uv"])
    monkeypatch.setattr(walkplan,"_route",lambda p,a,b,r:[] if a == b else [b])
    plan = dict(viewer="visitor",promise="Show both signs",length_s=36,start="c1",end="c3",
                stops=[dict(subject="c1",pause_s=3),dict(subject="c2",pause_s=3)])
    walkplan.write(p,plan)
    tl = json.loads((p/"tools/out/timeline.json").read_bytes())
    helper, = [k for k in tl["looks"] if k["target"].startswith("turn ")]
    subject = next(k for k in tl["looks"] if k["target"] == "c2")
    assert 60 < helper["angDeg"] < 120 and 60 < subject["angDeg"] < 120
    assert helper["t"]+helper["dur"]+.5 < subject["t"] < tl["stops"][0]["dep"]
    aim = proc.run(proc.node_cmd("scripts/aimcheck.mts"),p,120)
    assert aim.code == 0 and helper["target"] in aim.out, aim.out


@pytest.mark.node
def test_walk_exports_compile_and_meet_length(surveyed_project, good_plan):
    report = walkplan.write(surveyed_project,good_plan)
    source = (surveyed_project/"src/blocking.ts").read_text()
    for name in ["SUBJ","PATH","LOOKS","LEANS","PUPIL_BOOST_MM","BASE_SPEED","LENS_HFOV","TURN_PEAK_DEG",
                 "PORTAL_KEYS","PORTAL_LOOK","EFFECTS","FX_LOOK"]:
        assert f"export const {name}" in source
    assert proc.run(proc.node_cmd("node_modules/typescript/bin/tsc","--noEmit"),surveyed_project,120).code == 0
    timeline = json.loads((surveyed_project/"tools/out/timeline.json").read_text())
    assert report["length_s"] == timeline["durationS"]
    assert abs(report["length_s"] - good_plan["length_s"]) <= good_plan["length_s"]*.1
    assert all(k in {l["target"] for l in timeline["looks"]} for k in ["c1","c3"])
    record = json.loads((surveyed_project/"perplexity_plan.json").read_text())
    assert record["plan"]["promise"] == good_plan["promise"]


def test_start_subject_with_one_stop_becomes_the_opening_stop():
    scene = {"candidates": [{"id": "c1", "name": "cart"}, {"id": "c9", "name": "sign"}]}
    plan = {"viewer": "visitor", "promise": "Sign to cart.", "length_s": 55, "start": "c9", "end": "c1",
            "stops": [{"subject": "c1", "pause_s": 14}]}
    fixed, note = walkplan.normalize(plan, scene)
    assert [s["subject"] for s in fixed["stops"]] == ["c9", "c1"]
    assert fixed["stops"][0]["pause_s"] == 3 and "c9" in note
    assert plan["stops"] == [{"subject": "c1", "pause_s": 14}]
    assert walkplan.validate(fixed, scene) == []


@pytest.mark.parametrize("change", [{"start": "centre"}, {"start": "c1"},
                                    {"stops": [{"subject": "c9", "pause_s": 3}, {"subject": "c1", "pause_s": 3}]}])
def test_other_plans_are_left_as_submitted(change):
    scene = {"candidates": [{"id": "c1", "name": "cart"}, {"id": "c9", "name": "sign"}]}
    plan = {"viewer": "visitor", "promise": "Sign to cart.", "length_s": 55, "start": "c9", "end": "c1",
            "stops": [{"subject": "c1", "pause_s": 3}], **change}
    assert walkplan.normalize(plan, scene) == (plan, None)


def test_one_stop_refusal_says_how_to_open_on_a_subject():
    scene = {"candidates": [{"id": "c1", "name": "cart"}]}
    plan = {"viewer": "visitor", "promise": "Cart.", "length_s": 55, "start": "centre", "end": "c1",
            "stops": [{"subject": "c1", "pause_s": 3}]}
    assert any("first stop" in issue for issue in walkplan.validate(plan, scene))
