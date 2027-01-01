"""Blender 5.3 companion. Everything happens on a button press, without a running Review server."""
import hashlib
import json
import math
import os
from pathlib import Path
import uuid

import bpy
from bpy.props import StringProperty
from bpy_extras.io_utils import ImportHelper, ExportHelper
from mathutils import Matrix, Quaternion

from . import exchange as ex


def _local(filepath, suffix):
    filepath = os.fspath(filepath)
    if not filepath or filepath.startswith(("//", "\\\\")) or "://" in filepath:
        raise ex.ExchangeError("Choose a local file with an absolute path.")
    path = Path(filepath)
    if not path.is_absolute() or path.suffix.lower() != suffix:
        raise ex.ExchangeError("Choose a local " + suffix + " file.")
    return path


def _digest(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _document(walk):
    text = walk.get("sw_document")
    if not isinstance(text, bpy.types.Text) or _digest(text.as_string()) != walk.get("sw_hash"):
        raise ex.ExchangeError("The original exchange text changed or is missing. Open the film again.")
    return ex.check(json.loads(text.as_string()))


def _timing(walk):
    timing = walk.get("sw_timeline")
    if not isinstance(timing, bpy.types.Scene) or timing.get("sw_link") != walk.get("sw_link") or not timing.sequence_editor:
        raise ex.ExchangeError("The film's timing scene is missing. Undo its deletion.")
    return timing.sequence_editor


def _snapshot(walk):
    # The panel must not parse thousands of camera samples on each redraw.
    points = sorted((o["sw_point"], *o.location, o.get("dwell"), o.get("speed"))
                    for o in walk.objects if "sw_point" in o)
    times = sorted((s["sw_strip"], s.left_handle, s.right_handle)
                   for s in _timing(walk).strips if "sw_strip" in s)
    return _digest(repr((points, times)))


def changed(walk):
    try:
        return _snapshot(walk) != walk.get("sw_snapshot")
    except (ValueError, TypeError, AttributeError):
        return True


def _validate(doc):
    film = doc["film"]
    n, size, angle = film.get("frames"), film.get("size"), film.get("hFovDeg")
    if (type(n) is not int or n <= 0 or any(len(doc["camera"][k]) != n for k in ("pos", "quat"))
            or any(not 0.99 < math.hypot(*q) < 1.01 for q in doc["camera"]["quat"])):
        raise ex.ExchangeError("Expected a camera position and unit quaternion for each film frame.")
    if (not isinstance(size, list) or len(size) != 2 or any(type(d) is not int or not 4 <= d <= 65536 for d in size)
            or type(angle) not in (int, float) or not 1 <= angle < 173 or not 1 <= film["fps"] <= 32767):
        raise ex.ExchangeError("Check the film size, horizontal view angle and frame rate.")
    if any("base" in f for f in doc["fields"]):
        raise ex.ExchangeError("Choose the original exported file. This one already holds changes.")
    ex.world_to_room(doc["room"], 0, 0)
    points, strips = ex.positions(doc), ex.strips(doc)
    if any(s["channel"] > 128 or s["first"] < -1048574 or s["last"] > 1048574 for s in strips):
        raise ex.ExchangeError("This timeline exceeds Blender's channel or frame range.")
    return points, strips


def _set_clock(scene, film):
    scene.frame_start = 0
    scene.frame_end = film["frames"] - 1
    scene.render.fps = round(film["fps"])
    scene.render.fps_base = scene.render.fps / film["fps"]
    scene.render.resolution_x, scene.render.resolution_y = film["size"]
    scene.render.resolution_percentage = 100


def _reference_camera(walk, doc):
    data = bpy.data.cameras.new("Walkthrough reference")
    data.sensor_fit = 'HORIZONTAL'
    data.angle_x = math.radians(doc["film"]["hFovDeg"])
    data.clip_start, data.clip_end = 0.01, 10000
    camera = bpy.data.objects.new("Reference camera", data)
    walk.collection.objects.link(camera)
    walk.camera = camera
    camera.rotation_mode = 'QUATERNION'
    camera.lock_location = camera.lock_rotation = camera.lock_scale = (True,) * 3
    camera.lock_rotations_4d = camera.lock_rotation_w = camera.hide_select = True
    action = bpy.data.actions.new("Baked walk")
    slot = action.slots.new('OBJECT', camera.name)
    animation = camera.animation_data_create()
    animation.action = action
    animation.action_slot = slot
    layer = action.layers.new("Walk")
    curves = layer.strips.new(type='KEYFRAME').channelbag(slot, ensure=True).fcurves
    positions = [ex.to_blender(p) for p in doc["camera"]["pos"]]
    rotations = []
    for q in doc["camera"]["quat"]:
        rot = Quaternion(ex.quat_to_blender(q)).normalized()
        if rotations and rot.dot(rotations[-1]) < 0:
            rot.negate()
        rotations.append(rot)
    for path, samples in (("location", positions), ("rotation_quaternion", rotations)):
        for index, values in enumerate(zip(*samples)):
            curve = curves.new(path, index=index)
            curve.keyframe_points.add(len(values))
            curve.keyframe_points.foreach_set("co", [v for i, x in enumerate(values) for v in (i, x)])
            for key in curve.keyframe_points:
                key.interpolation = 'LINEAR'
            curve.update()
            curve.lock = True


def _waypoint(walk, i, pos, fields):
    obj = bpy.data.objects.new(pos["object"], None)
    walk.collection.objects.link(obj)
    obj["sw_point"], obj["sw_link"] = i, walk["sw_link"]
    obj.location = pos["location"]
    waypoint = pos["ref"]["list"] == "PATH"
    obj.empty_display_type = 'CIRCLE' if waypoint else 'SPHERE'
    obj.empty_display_size = 0.28 if waypoint else 0.18
    obj.show_name = obj.show_in_front = True
    obj.lock_rotation = obj.lock_scale = (True,) * 3
    # Both Blender ground axes generally contribute to both room coordinates.
    locked = not (fields["u"]["edit"] and fields["v"]["edit"])
    obj.lock_location = (locked, locked, waypoint or not fields["y"]["edit"])
    for key in ("dwell", "speed"):
        field = fields.get(key)
        if field and field["edit"]:
            obj[key] = float(field["value"] or 0)
            smallest = 0.001 if key == "speed" and field["value"] is not None else 0
            obj.id_properties_ui(key).update(min=smallest, max=3600, precision=3)
    reasons = [f.get("why", "Read only") for f in fields.values() if not f["edit"]]
    if reasons:
        obj["sw_reason"] = str(reasons[0])


def open_film(context, filepath):
    path = _local(filepath, ".json")
    doc = ex.load(path)
    points, strips = _validate(doc)
    original = context.window.scene
    cameras, actions = set(bpy.data.cameras), set(bpy.data.actions)
    walk = bpy.data.scenes.new("Walkthrough")
    timing = bpy.data.scenes.new("Walkthrough timing")
    text = bpy.data.texts.new("Original exchange.json")
    try:
        text.use_module = False
        text.write(json.dumps(doc, allow_nan=False, indent=1))
        walk["sw_document"], walk["sw_hash"] = text, _digest(text.as_string())
        walk["sw_timeline"], walk["sw_source"] = timing, str(path)
        walk["sw_link"] = timing["sw_link"] = uuid.uuid4().hex
        _set_clock(walk, doc["film"])
        _set_clock(timing, doc["film"])
        _reference_camera(walk, doc)
        for i, point in enumerate(points):
            fields = {f["path"][0]: f for f in doc["fields"] if f["ref"] == point["ref"]}
            _waypoint(walk, i, point, fields)
        editor = timing.sequence_editor_create()
        for i, s in enumerate(strips):
            strip = editor.strips.new_effect(s["object"], 'COLOR', s["channel"], s["first"],
                                             length=s["last"] - s["first"])
            strip["sw_strip"], strip["sw_link"] = i, walk["sw_link"]
            strip.lock = not any(k is not None and doc["fields"][k]["edit"] for k in (s["start"], s["end"]))
            strip.color = (0.17, 0.25, 0.31) if strip.lock else (0.08, 0.43, 0.38)
        walk["sw_snapshot"] = _snapshot(walk)
        if returned(walk) != doc:
            raise ex.ExchangeError("The film loses precision in Blender. No changes made.")
        context.window.scene = walk
        walk.frame_set(0)
    except Exception:
        context.window.scene = original
        for obj in list(walk.objects):
            bpy.data.objects.remove(obj, do_unlink=True)
        bpy.data.scenes.remove(walk)
        bpy.data.scenes.remove(timing)
        bpy.data.texts.remove(text)
        for collection, before in ((bpy.data.cameras, cameras), (bpy.data.actions, actions)):
            for block in set(collection) - before:
                if not block.users:
                    collection.remove(block)
        raise
    return walk


def load_scan(walk, filepath):
    doc = _document(walk)
    path = _local(filepath, ".ply")
    if path.name != doc["scan"].get("file"):
        raise ex.ExchangeError("Select the first place's original PLY in the project's public folder.")
    if any(o.get("sw_scan") for o in walk.objects):
        raise ex.ExchangeError("This scene already has a scan.")
    before = set(walk.objects)
    clouds = set(bpy.data.pointclouds)
    try:
        bpy.ops.wm.ply_import(filepath=str(path))
        added = list(set(walk.objects) - before)
        if len(added) != 1 or added[0].type != 'POINTCLOUD' or added[0].data.type != 'GAUSSIAN_SPLAT':
            raise ex.ExchangeError("Expected one Gaussian splat PLY.")
        scan = added[0]
        scan.matrix_world = Matrix(ex.scan_matrix(doc))
        scan["sw_scan"] = True
        scan.lock_location = scan.lock_rotation = scan.lock_scale = (True,) * 3
        scan.hide_select = True
    except Exception:
        for obj in set(walk.objects) - before:
            bpy.data.objects.remove(obj, do_unlink=True)
        for cloud in set(bpy.data.pointclouds) - clouds:
            if not cloud.users:
                bpy.data.pointclouds.remove(cloud)
        raise


def _spec(item, prop, specs, walk):
    index = item.get(prop)
    if item.get("sw_link") != walk["sw_link"] or type(index) is not int or not 0 <= index < len(specs):
        raise ex.ExchangeError(f"{item.name} is not from this film.")
    return specs[index]


def returned(walk):
    doc = _document(walk)
    points, strips = ex.positions(doc), ex.strips(doc)
    positions, times, numbers = [], [], []
    for obj in walk.objects:
        if "sw_point" not in obj:
            continue
        spec = _spec(obj, "sw_point", points, walk)
        if obj.parent or obj.constraints or obj.animation_data:
            raise ex.ExchangeError(f"{obj.name} needs a fixed position without parents, constraints or keys.")
        positions.append(dict(spec, object=obj.name, location=list(obj.location)))
        for f in doc["fields"]:
            if f["ref"] != spec["ref"] or f["path"][0] not in ("dwell", "speed") or not f["edit"]:
                continue
            key = f["path"][0]
            if key not in obj:
                raise ex.ExchangeError(f"{obj.name} is missing its {key}.")
            if f["value"] is None and obj[key] == 0:
                continue
            numbers.append(dict(object=obj.name, ref=spec["ref"], path=f["path"], value=obj[key]))
    for strip in _timing(walk).strips:
        if strip.type == 'META':
            raise ex.ExchangeError("Ungroup the timing strips before sending changes.")
        if "sw_strip" not in strip:
            continue
        spec = _spec(strip, "sw_strip", strips, walk)
        times.append(dict(spec, object=strip.name, first=strip.left_handle, last=strip.right_handle))
    return ex.apply_moves(doc, positions, times, numbers)


def write_return(walk, filepath):
    path = _local(str(filepath), ".json")
    if os.path.lexists(path):
        raise ex.ExchangeError("That file exists. Choose a new return filename.")
    source = _local(walk["sw_source"], ".json")
    doc = returned(walk)
    if ex.load(source) != _document(walk):
        raise ex.ExchangeError("The original export changed. Open the latest exchange and repeat the edits.")
    ex.save(doc, path, replace=False)
    return sum("base" in f for f in doc["fields"])


def _failure(operator, err):
    operator.report({'ERROR'}, str(err).partition("\n")[0][:300] or "Cannot use this exchange.")
    return {'CANCELLED'}


class SW_OT_open_film(bpy.types.Operator, ImportHelper):
    bl_idname = "splat_walkthrough.open_film"
    bl_label = "Open Film"
    bl_options = {'UNDO'}
    filename_ext = ".json"
    filter_glob: StringProperty(default="*.json", options={'HIDDEN'})

    def execute(self, context):
        try:
            open_film(context, self.filepath)
        except (OSError, LookupError, ValueError, TypeError, RuntimeError, OverflowError) as err:
            return _failure(self, err)
        return {'FINISHED'}


class SW_OT_load_scan(bpy.types.Operator, ImportHelper):
    bl_idname = "splat_walkthrough.load_scan"
    bl_label = "Load Scan"
    bl_options = {'UNDO'}
    filename_ext = ".ply"
    filter_glob: StringProperty(default="*.ply", options={'HIDDEN'})

    @classmethod
    def poll(cls, context):
        return "sw_document" in context.scene

    def execute(self, context):
        try:
            load_scan(context.scene, self.filepath)
        except (OSError, LookupError, ValueError, TypeError, RuntimeError) as err:
            return _failure(self, err)
        return {'FINISHED'}


class SW_OT_send_back(bpy.types.Operator, ExportHelper):
    bl_idname = "splat_walkthrough.send_back"
    bl_label = "Send Back"
    filename_ext = ".json"
    filter_glob: StringProperty(default="*.json", options={'HIDDEN'})

    @classmethod
    def poll(cls, context):
        return "sw_document" in context.scene

    def invoke(self, context, event):
        self.filepath = str(Path(context.scene["sw_source"]).with_name("exchange.returned.json"))
        return super().invoke(context, event)

    def execute(self, context):
        try:
            count = write_return(context.scene, self.filepath)
        except (OSError, LookupError, ValueError, TypeError, RuntimeError, OverflowError) as err:
            return _failure(self, err)
        self.report({'INFO'}, f"Saved {count} edits. Check with node review/review.mts exchange import <project> --file <return.json>")
        return {'FINISHED'}


class SW_PT_film(bpy.types.Panel):
    bl_label = "Splat Walkthrough"
    bl_idname = "SW_PT_film"
    bl_space_type = 'VIEW_3D'
    bl_region_type = 'UI'
    bl_category = "Walkthrough"

    def draw(self, context):
        ui, walk = self.layout, context.scene
        ui.label(text="Blender's picture is a guide.")
        ui.label(text="Check the film in the review window.")
        ui.operator(SW_OT_open_film.bl_idname)
        if "sw_document" not in walk:
            return
        ui.operator(SW_OT_load_scan.bl_idname)
        timing = walk.get("sw_timeline")
        if timing:
            ui.label(text="Edit strips in " + timing.name)
        if changed(walk):
            ui.label(text="Camera out of date. Re-export after import.", icon='ERROR')
        else:
            ui.label(text="Camera baked on import.")
        obj = context.active_object
        if obj and "sw_point" in obj:
            ui.label(text=obj.name)
            for name, label in (("speed", "Speed (m/s)"), ("dwell", "Dwell (s)")):
                if name in obj:
                    ui.prop(obj, f'["{name}"]', text=label)
            if "sw_reason" in obj:
                ui.label(text=obj["sw_reason"], icon='LOCKED')
        ui.operator(SW_OT_send_back.bl_idname)
        ui.label(text="Saves a new JSON file only.")


register, unregister = bpy.utils.register_classes_factory((SW_OT_open_film, SW_OT_load_scan, SW_OT_send_back, SW_PT_film))
