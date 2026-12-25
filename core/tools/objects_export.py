"""python -I tools/objects.py export: the measured objects as CSV, JSON and USD boxes in out/objects/.

rows() picks the objects and rounds and cleans every value once. The three writers only print those rows, so the
formats cannot disagree. The scan is not decoded and src/ is only read. Fields come from a fixed list: anything else in
the inventory (the user's own words, digests, paths, cameras) stays out.
"""
import copy
import csv
import io
import json
import math
import os
import re
import unicodedata

FORMAT = "splat-walkthrough-object-export"
FORMATS = ("csv", "json", "usda")
BASIS = ("Boxes, not exact shapes. Sizes are as good as the scan's scale. Not a survey. Colors are as scanned, "
         "with the light of that day.")
COLUMNS = ("number key id name kind place room_u_m room_v_m room_height_m world_x_m world_y_m world_z_m length_m "
           "width_m height_m turn_deg color colors confidence flags status note scale_from basis").split()
FRAMES = ("Room: u and v on the floor, height above it. World: x, y up, z, with the floor at y = 0. Positions are the "
          "middle of the box. The turn goes from +u toward +v.")
AXIS_TOLERANCE = .001  # How far the room's axes may be from unit length and a right angle in a USD file.
THIN = .001  # USD needs a box with some thickness, in meters. splat:size keeps the measured value.
MAX_PATHS = 5  # Printed file names. The whole summary stays within eight lines.
CONTROLS = {"Cc", "Cs", "Zl", "Zp"}  # Control characters, lone surrogates, line and paragraph separators.
DIRECTION = set("\u061c\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069\ufeff")


def clean(text):
    """Text from the inventory as one plain line. It is data for a client's program, never markup."""
    text = text if isinstance(text, str) else ""
    return " ".join("".join(" " if c in DIRECTION or unicodedata.category(c) in CONTROLS else c for c in text).split())


def near(value, digits=3):
    return round(float(value), digits) + 0.  # + 0. turns -0.0 into 0.0


def status(module, e):
    if e["state"] == "look":
        return "needs another look"
    record = e.get("confirmed") or {}
    if record.get("digest") == module.confirmation_digest(e) and record.get("by") in ("user", "agent"):
        return f"confirmed by {record['by']}"
    return "not confirmed"


def place(module, k):
    """Name and frames of a place. Matrices are lists of rows for column vectors."""
    cfg, frame = module.scene.DEFS[k], module.place_record(k)["frame"]
    (cx, cz), (ax, az), (nx, nz) = frame["C"], frame["A"], frame["N"]
    turn = module.scene.rotation(k).tolist()
    matrices = dict(worldFromRoom=[[ax, 0, nx, cx], [0, 1, 0, 0], [az, 0, nz, cz], [0, 0, 0, 1]],
                    worldFromScan=[[frame["scale"] * v for v in row] + [shift]
                                   for row, shift in zip(turn, (0, -frame["floor"], 0))] + [[0, 0, 0, 1]])
    for name, m in matrices.items():
        matrices[name] = [[near(v, 9) for v in row] for row in m]
        module.require(all(math.isfinite(v) for row in m for v in row), f"place {k} has an unusable frame")
    return dict(name=clean(cfg.get("name")) or f"place {k}", scaleFrom=clean(cfg.get("scaleFrom")), **matrices)


def row(module, e, frame):
    key, (u, v, h) = e["key"], e["at"]["room"]
    module.require(isinstance(key, str) and re.fullmatch("[A-Za-z_][A-Za-z0-9_]*", key),
                   f"{e['id']} has an unusable key")
    module.require(isinstance(e.get("flags"), list), f"{e['id']} has unusable flags")
    colors = [dict(hex="#" + "".join(f"{round(x * 255):02x}" for x in c["rgb"]), share=near(c["share"], 2))
              for c in e["colors"]]
    return dict(number=e["number"], key=key, id=e["id"], name=clean(e.get("name")) or "unnamed",
                kind=clean(e.get("kind")),
                place=e["place"], room=[near(x) for x in (u, v, h)],
                world=[near(sum(a * b for a, b in zip(r, (u, h, v, 1)))) for r in frame["worldFromRoom"][:3]],
                size=[near(x) for x in e["size"]], turnDeg=near(e["yawDeg"], 2) % 180, color=colors[0]["hex"],
                colors=colors, confidence=near(e["confidence"]["score"], 2), flags=[clean(f) for f in e["flags"]],
                status=status(module, e), note=clean(e.get("note")))


def rows(module, doc, everything):
    """The exported rows, their places, and what was left out."""
    entries = [e for e in doc["objects"] if not module.PLACE_FLAG or e["place"] == module.scene.PLACE]
    module.require(entries, "no objects in the inventory. Start with propose and add")
    entries.sort(key=lambda e: (e["place"], e["number"]))
    shown = [e for e in entries if clean(e.get("kind")).casefold() != "person" or e.get("mayAppear") is True]
    module.require(shown, "only people without mayAppear in the inventory. Nothing to export")
    chosen = [e for e in shown if everything or module.usable(e, "send")]
    module.require(chosen, "no user-confirmed object. Use confirm --by user, or --all for a draft")
    places = {k: place(module, k) for k in sorted({e["place"] for e in chosen})}
    result, keys = [], set()
    for e in chosen:
        result.append(row(module, e, places[e["place"]]))
        module.require(e["key"] not in keys, f"{e['id']} has the same key as another object")
        keys.add(e["key"])
    states = [status(module, e) for e in shown]
    return result, places, dict(people=len(entries) - len(shown), look=states.count("needs another look"),
                                waiting=sum(s in ("not confirmed", "confirmed by agent") for s in states),
                                notes=sum(bool(r["note"]) for r in result))


def color_text(r):
    return "; ".join(f"{c['hex']} {round(c['share'] * 100)}%" for c in r["colors"])


def cell(text):
    """Spreadsheets run a cell that starts like a formula. The apostrophe makes it text."""
    return "'" + text if text.startswith(tuple("=+-@\uff1d\uff0b\uff0d\uff20")) else text


def csv_file(found, places):
    out = io.StringIO(newline="")
    table = csv.writer(out, lineterminator="\r\n")
    table.writerow(COLUMNS)
    for r in found:
        table.writerow([r["number"], *map(cell, (r["key"], r["id"], r["name"], r["kind"], places[r["place"]]["name"])),
                        *r["room"], *r["world"], *r["size"], r["turnDeg"], r["color"], color_text(r), r["confidence"],
                        *map(cell, ("; ".join(r["flags"]), r["status"], r["note"], places[r["place"]]["scaleFrom"],
                                    BASIS))])
    return out.getvalue().encode("utf-8-sig")  # Excel needs the mark to read accents.


def json_file(found, places, draft):
    doc = dict(format=FORMAT, version=1, draft=draft, basis=BASIS, units="meters",
               axes=dict(room=["u", "v", "height"], world=["x", "y", "z"], up="+Y", size=["length", "width", "height"],
                         turnDeg="+u toward +v", position="middle of the box",
                         matrices="4 x 4, a list of rows, for column vectors: result = matrix * input",
                         worldFromRoom="input (u, height, v, 1)",
                         worldFromScan="input (x, y, z, 1) of the PLY the project reads"),
               places={str(k): p for k, p in places.items()}, objects=found)
    return (json.dumps(doc, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode()


def quoted(text):
    return '"' + text.replace("\\", "\\\\").replace('"', '\\"') + '"'


def number(x):
    return str(int(x)) if x == int(x) else repr(x)


def group(values):
    return "(" + ", ".join(map(number, values)) + ")"


def matrix(m):
    """USD matrices are for row vectors: the transpose of the JSON's."""
    return "( " + ", ".join(group(column) for column in zip(*m)) + " )"


def linear(hexed):
    """Display color to the linear light that displayColor holds."""
    values = [v / 255 for v in bytes.fromhex(hexed[1:])]
    return [near(v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4, 5) for v in values]


def usda_file(module, found, k, frame, draft):
    m = frame["worldFromRoom"]
    ax, az, nx, nz = m[0][0], m[2][0], m[0][2], m[2][2]
    long_a, long_n = math.hypot(ax, az), math.hypot(nx, nz)
    module.require(max(abs(long_a - 1), abs(long_n - 1)) <= AXIS_TOLERANCE,
                   f"the room frame of place {k} is not unit length (A {long_a:.4f}, N {long_n:.4f}). "
                   "No USD, use --format csv")
    # Not mirrored: +U, up and +V must be a right-handed set.
    module.require(max(abs(ax * nx + az * nz), abs(ax * nz - nx * az - 1)) <= AXIS_TOLERANCE,
                   f"the room frame of place {k} is mirrored or skewed. No USD, use --format csv")
    lines = ["#usda 1.0", "(", '    defaultPrim = "Objects"',
             "    doc = " + quoted(("Draft: not every object is confirmed. " if draft else "") + BASIS + " " + FRAMES),
             "    metersPerUnit = 1", '    upAxis = "Y"', ")", "", 'def Xform "Objects"', "{",
             f'    def Xform "p{k}"', "    {",
             f"        custom string splat:name = {quoted(frame['name'])}",
             "        custom string splat:frame = "
             '"Local X = room U, Y = up, Z = room V. This transform takes the room to the world."',
             f"        custom string splat:scaleFrom = {quoted(frame['scaleFrom'])}",
             f"        custom matrix4d splat:worldFromScan = {matrix(frame['worldFromScan'])}",
             f"        matrix4d xformOp:transform = {matrix(m)}",
             '        uniform token[] xformOpOrder = ["xformOp:transform"]']
    for r in found:
        (u, v, h), (length, width, height) = r["room"], r["size"]
        lines += ["", f'        def Cube "{r["key"]}"', "        {"] + ["            " + line for line in (
            "float3[] extent = [(-0.5, -0.5, -0.5), (0.5, 0.5, 0.5)]",
            f"color3f[] primvars:displayColor = [{group(linear(r['color']))}]",
            "double size = 1",
            f"custom int splat:number = {r['number']}",
            f"custom string splat:id = {quoted(r['id'])}",
            f"custom string splat:name = {quoted(r['name'])}",
            f"custom string splat:kind = {quoted(r['kind'])}",
            f"custom double splat:confidence = {number(r['confidence'])}",
            f"custom string splat:status = {quoted(r['status'])}",
            f"custom string splat:flags = {quoted('; '.join(r['flags']))}",
            f"custom string splat:color = {quoted(r['color'])}",
            f"custom string splat:colors = {quoted(color_text(r))}",
            f"custom string splat:note = {quoted(r['note'])}",
            f"custom double3 splat:size = {group(r['size'])}",
            f"double3 xformOp:translate = {group((u, h, v))}",
            # The inventory turns +U toward +V, which is +X toward +Z here. rotateY goes the other way.
            f"float xformOp:rotateY = {number(-r['turnDeg'])}",
            f"float3 xformOp:scale = {group([max(THIN, x) for x in (length, height, width)])}",
            'uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:rotateY", "xformOp:scale"]')] + ["        }"]
    return ("\n".join(lines) + "\n    }\n}\n").encode()


def output_folder(module):
    folder = module.ROOT / "out" / "objects"
    module.require(folder.resolve() == module.ROOT.resolve() / "out" / "objects", "out/objects leads to another folder")
    return folder


def exported(folder, stem):
    """(version, name ending) of every file of this kind of export so far."""
    if not folder.is_dir():
        return []
    names = re.compile(re.escape(stem) + r"_v([0-9]+)((?:_p[0-9]+)?\.(?:csv|json|usda))", re.I)
    return [(int(m.group(1)), m.group(2).lower()) for m in map(names.fullmatch, os.listdir(folder)) if m]


def latest(folder, stem):
    """The highest version so far, or 0."""
    return max([version for version, _ in exported(folder, stem)] or [0])


def same_places(folder, stem, version, files):
    """No USD file of a place that has left the export may stay in the latest set."""
    wanted = {tail for tail in files if tail.endswith(".usda")}
    return not wanted or wanted == {tail for v, tail in exported(folder, stem) if v == version and tail.endswith(".usda")}


def publish(module, stem, files):
    """Write the set {name ending: bytes} under one new number, or nothing if the latest set is the same."""
    folder = output_folder(module)
    version = latest(folder, stem)

    def paths(n):
        return {folder / f"{stem}_v{n}{tail}": data for tail, data in files.items()}
    if version and same_places(folder, stem, version, files) and all(
            p.is_file() and p.read_bytes() == data for p, data in paths(version).items()):
        return list(paths(version)), False
    folder.mkdir(parents=True, exist_ok=True)
    output_folder(module)
    made = []
    try:
        for path, data in paths(version + 1).items():
            with open(path, "xb") as f:  # Never over a file that is already there.
                made.append((path, os.fstat(f.fileno())))
                f.write(data)
    except BaseException:
        for path, created in made:
            try:
                if os.path.samestat(path.lstat(), created):
                    path.unlink()
            except OSError:
                pass  # Report the first failure, not this one.
        raise
    return list(paths(version + 1)), True


def run(module, doc, args):
    doc = copy.deepcopy(doc)
    module.metadata(doc)  # Today's keys and scores, in memory only.
    found, places, counts = rows(module, doc, args.all)
    wanted = FORMATS if args.format == "all" else (args.format,)
    files = {}
    if "csv" in wanted:
        files[".csv"] = csv_file(found, places)
    if "json" in wanted:
        files[".json"] = json_file(found, places, args.all)
    if "usda" in wanted:
        several = len(module.scene.DEFS) > 1 and not module.PLACE_FLAG
        for k, frame in places.items():  # Places have no true position relative to each other: one file each.
            files[f"_p{k}.usda" if several else ".usda"] = usda_file(
                module, [r for r in found if r["place"] == k], k, frame, args.all)
    stem = (module.ROOT.name + "_objects" + (f"_p{module.scene.PLACE}" if module.PLACE_FLAG else "")
            + ("_draft" if args.all else ""))
    paths, new = publish(module, stem, files)
    print(f"{len(found)} {'written' if new else 'unchanged, nothing written'}, "
          f"{counts['waiting']} not confirmed by the user, {counts['look']} need another look, {counts['people']} people left out")
    names = [p.relative_to(module.ROOT).as_posix() for p in paths]
    if len(names) > MAX_PATHS:
        names[MAX_PATHS - 1:] = [f"and {len(names) - MAX_PATHS + 1} more in out/objects"]
    print("\n".join(names))
    # Free text, and the user's yes does not cover it. One line, so the summary stays short.
    notes = counts["notes"]
    free = [f"{notes} note{'s' * (notes > 1)}"] * bool(notes)
    free += ["the scale source"] * any(frame["scaleFrom"] for frame in places.values())
    if free:
        text = " and ".join(free)
        print(f"{text[0].upper()}{text[1:]} {'go' if notes > 1 or len(free) > 1 else 'goes'} out with the files. "
              "Read before sending.")
    unnamed = [str(k) for k in places if not clean(module.scene.DEFS[k].get("name"))]
    if unnamed:
        print(f"place {', '.join(unnamed)} has no name in src/scene.json")
