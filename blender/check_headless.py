"""Run in a fresh Blender 5.3 background process. See README.md for the command."""
import json
import math
from pathlib import Path
import struct
import sys
import tempfile

import bpy
from mathutils import Quaternion

ROOT = Path(__file__).resolve().parent
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT))
import splat_walkthrough_link as addon
from splat_walkthrough_link import exchange, scene


def refuse(action, part):
    try:
        action()
    except (ValueError, RuntimeError, OSError) as err:
        assert part in str(err), str(err)
        return
    raise AssertionError("Expected refusal: " + part)


def tiny_scan(path):
    keys = "x y z nx ny nz f_dc_0 f_dc_1 f_dc_2 opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3".split()
    with path.open("xb") as f:
        fields = "".join("property float " + key + "\n" for key in keys)
        f.write(("ply\nformat binary_little_endian 1.0\nelement vertex 5\n" + fields + "end_header\n").encode())
        for i in range(5):
            f.write(struct.pack("<17f", i, 0, 0, 0, 0, 0, .1, .2, .3, 2, -2, -2, -2, 1, 0, 0, 0))


def check(folder):
    path = folder / "exchange.json"
    source = ROOT.parent / "review/test/contract/exchange.json"
    original = source.read_bytes()
    path.write_bytes(original)
    doc = exchange.load(path)
    previous = bpy.context.scene
    names = list(previous.objects.keys())
    assert bpy.ops.splat_walkthrough.open_film(filepath=str(path)) == {"FINISHED"}
    walk = bpy.context.scene
    timing = walk["sw_timeline"]
    assert walk != previous and timing != previous and walk != timing
    assert list(previous.objects.keys()) == names and not walk.sequence_editor
    assert not walk["sw_document"].use_module
    assert not scene.changed(walk) and scene.returned(walk) == doc
    assert walk.frame_start == 0 and walk.frame_end == doc["film"]["frames"] - 1
    assert abs(math.degrees(walk.camera.data.angle_x) - doc["film"]["hFovDeg"]) < 1e-4
    for i in (0, 167, walk.frame_end):
        walk.frame_set(i)
        assert all(abs(a - b) < 1e-5 for a, b in zip(walk.camera.location, exchange.to_blender(doc["camera"]["pos"][i])))
        expected = Quaternion(exchange.quat_to_blender(doc["camera"]["quat"][i])).normalized()
        assert abs(abs(walk.camera.rotation_quaternion.dot(expected)) - 1) < 1e-5
    assert all(walk.camera.lock_location) and all(walk.camera.lock_rotation)
    assert tuple(walk.objects["Waypoint 1"].lock_location) == (False, False, True)
    strips = timing.sequence_editor.strips
    specs = exchange.strips(doc)
    assert len(strips) == len(specs)
    for strip in strips:
        spec = specs[strip["sw_strip"]]
        assert (strip.channel, strip.left_handle, strip.right_handle) == (spec["channel"], spec["first"], spec["last"])
    print("PASS camera, inert source, strip placement and no-op", len(specs), "strips")

    ply = folder / "scene.ply"
    tiny_scan(ply)
    before = ply.read_bytes()
    assert bpy.ops.splat_walkthrough.load_scan(filepath=str(ply)) == {"FINISHED"}
    cloud = next(o for o in walk.objects if o.type == "POINTCLOUD")
    assert cloud.data.type == "GAUSSIAN_SPLAT" and len(cloud.data.points) == 5
    for row, want in zip(cloud.matrix_world, exchange.scan_matrix(doc)):
        assert all(abs(a - b) < 1e-5 for a, b in zip(row, want))
    assert ply.read_bytes() == before
    assert not scene.changed(walk)
    refuse(lambda: scene.load_scan(walk, ply), "already has a scan")
    refuse(lambda: scene.load_scan(walk, "https://example.invalid/scene.ply"), "local")
    print("PASS native five-splat PLY and placement")

    point = walk.objects["Waypoint 1"]
    point.name = "An edited name"
    point.location.x += 0.2
    point["dwell"] = 1.1
    walk.objects["Subject frame"].location.z += 0.25
    look = next(s for s in strips if specs[s["sw_strip"]]["row"] == "looks" and specs[s["sw_strip"]]["entry"] == 1)
    look.content_start += 12
    assert scene.changed(walk)
    blend = folder / "Saved walk.blend"
    bpy.ops.wm.save_as_mainfile(filepath=str(blend), check_existing=False)
    bpy.ops.wm.open_mainfile(filepath=str(blend), load_ui=False, use_scripts=False)
    walk = next(s for s in bpy.data.scenes if "sw_document" in s)
    bpy.context.window.scene = walk
    assert scene.changed(walk)
    out = folder / "exchange.returned.json"
    assert bpy.ops.splat_walkthrough.send_back(filepath=str(out)) == {"FINISHED"}
    values = exchange.load(out)
    changes = [(f["ref"]["list"], f["path"], f["base"], f["value"]) for f in values["fields"] if "base" in f]
    assert changes == [("PATH", ["u"], 1.5, 1.7), ("PATH", ["dwell"], 0.8, 1.1),
                       ("SUBJ", ["y"], 1.4, 1.65), ("LOOKS", ["o"], 0.3, 0.7)], changes
    print("PASS save/reopen and exactly four changed fields", json.dumps(changes))
    refuse(lambda: scene.write_return(walk, out), "exists")
    refuse(lambda: scene.write_return(walk, path), "exists")
    assert exchange.load(out) == values
    stale = folder / "stale.json"
    path.write_bytes(original.replace(b'"name":"radix-room"', b'"name":"changed"'))
    refuse(lambda: scene.write_return(walk, stale), "original export changed")
    path.write_bytes(original)
    assert not stale.exists()
    strip = next(s for s in walk["sw_timeline"].sequence_editor.strips if s.lock)
    strip.lock = False
    strip.content_start += 3
    refuse(lambda: scene.returned(walk), "cannot be moved")
    strip.content_start -= 3
    strip.lock = True
    waypoint = walk.objects["An edited name"]
    dup = waypoint.copy()
    walk.collection.objects.link(dup)
    refuse(lambda: scene.returned(walk), "copy")
    bpy.data.objects.remove(dup, do_unlink=True)
    bpy.data.objects.remove(waypoint, do_unlink=True)
    refuse(lambda: scene.returned(walk), "Waypoint 1")
    assert path.read_bytes() == original
    print("PASS protected files, stale source, locked timing, renamed, copied and deleted points")

    other = folder / "computed.json"
    next(f for f in doc["fields"] if f["ref"]["list"] == "PATH" and f["path"] == ["u"]).update(
        edit=False, why="Computed walk")
    exchange.save(doc, other)
    assert bpy.ops.splat_walkthrough.open_film(filepath=str(other)) == {"FINISHED"}
    second = bpy.context.scene
    locked = next(o for o in second.objects if o.name.startswith("Waypoint 0"))
    assert all(locked.lock_location)
    locked.location.x += 1
    refuse(lambda: scene.returned(second), "Computed walk")
    doc["camera"]["quat"].pop()
    exchange.save(doc, other)
    count = len(bpy.data.scenes)
    refuse(lambda: bpy.ops.splat_walkthrough.open_film(filepath=str(other)), "camera")
    assert len(bpy.data.scenes) == count
    print("PASS read-only and malformed camera refusals")


if __name__ == "__main__":
    if not bpy.app.background or bpy.app.online_access or bpy.context.preferences.filepaths.use_scripts_auto_execute:
        raise RuntimeError("Run in background, offline, with auto-execution disabled.")
    addon.register()
    try:
        with tempfile.TemporaryDirectory(prefix="Blender café ") as temp:
            check(Path(temp))
            if "--" in sys.argv:
                target = Path(sys.argv[sys.argv.index("--") + 1])
                with target.open("xb") as dest:
                    dest.write((Path(temp) / "exchange.returned.json").read_bytes())
    finally:
        addon.unregister()
