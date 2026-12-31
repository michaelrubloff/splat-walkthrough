"""Make a private, read-only survey report for one inventoried object.

python -I tools/inspection.py OBJECT --label "Check base plate" --out out/check-1 [--capture]
The optional capture index validates existing aligned pairs. Photos never enter the report.
"""
import argparse
import html
import json
import math
from pathlib import Path
import sys
import tempfile

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import captureviews
import gfxplace
import objects as inventory
from objects_repaint import source_rows


def cameras(center):
    """Suggest aligned cameras with the object center in the frustum. Occlusion remains unknown."""
    from scipy.spatial.transform import Rotation
    document, _ = captureviews.inputs()
    lens = document["lens"]
    half = math.tan(math.radians(lens["hFov"]) / 2)
    rows = []
    for n, pair in enumerate(document["pairs"]):
        pose = pair["render"]
        delta = np.array(center) - pose["pos"]
        x, y, z = Rotation.from_quat(pose["quat"]).inv().apply(delta)
        if z >= -.1:
            continue
        u, v = .5 - x / (2*z*half), .5 + y * lens["width"] / (2*z*half*lens["height"])
        if 0 <= u <= 1 and 0 <= v <= 1:
            rows.append(dict(pair=n, uv=[round(u, 5), round(v, 5)], distanceM=round(float(np.linalg.norm(delta)), 3)))
    return dict(alignment=document["alignment"], poseDigest=document["poses"]["digest"],
                candidates=sorted(rows, key=lambda row: row["distanceM"])[:3], photoIncluded=False,
                visibilityChecked=False)


def pictures(folder, cloud, mask, entry, center):
    """Reproject the full survey with occluders, then crop only what is visible."""
    views = []
    for frame in entry["views"][:3]:
        number = frame["survey"]
        if type(number) is not int or number < 0:
            raise ValueError("invalid survey index")
        camera = cloud.views.get(number)
        if not camera or camera != frame["camera"]:
            raise ValueError("Survey cameras changed since selection")
        rgb, _, weight = inventory.views.blend(cloud, camera, membership=mask)
        y, x = np.where(weight >= .5)
        if not len(x):
            continue
        box = tuple(map(int, (min(x), min(y), max(x)+1, max(y)+1)))
        image = Image.fromarray(np.rint(255 * rgb.clip(0, 1)).astype("u1"))
        crop = gfxplace.crop_box(box, image.size, (180, 130))
        name = f"survey-{number}"
        image.save(folder / (name + ".png"))
        image.crop(crop).save(folder / (name + "-detail.png"))
        views.append(dict(survey=number, camera=camera, preview=name+".png", detail=name+"-detail.png",
                          visibleCells=len(x), frame=list(image.size), bounds=box, crop=crop,
                          distanceM=round(float(np.linalg.norm(inventory.eye(cloud.k, camera) - center)), 3)))
    if not views:
        raise ValueError("no visible selection in the saved survey views")
    return views


def page(doc):
    esc = html.escape
    cards = []
    for view in doc["views"]:
        x, y, right, bottom = view["bounds"]
        w, h = view["frame"]
        cards.append(f'''<figure><figcaption>Survey {view["survey"]} · {view["distanceM"]:.2f} m from center</figcaption>
<div class="pair"><div class="shot"><img src="{view["preview"]}" alt="Survey view {view["survey"]}">
<svg aria-hidden="true" viewBox="0 0 {w} {h}"><rect x="{x}" y="{y}" width="{right-x}" height="{bottom-y}"/></svg></div>
<img src="{view["detail"]}" alt="Close-up of the visible selection"></div></figure>''')
    def vector(values):
        return " / ".join(f"{v:.3f}" for v in values) + " m"
    cap = doc.get("capture")
    capture = "Capture pairs omitted."
    if cap:
        matches = ", ".join(str(a["pair"]) for a in cap["candidates"]) or "none"
        capture = f"Aligned capture indices (from zero) with center in frame — {matches}. Visibility unverified."
    return f'''<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline'">
<title>{esc(doc["label"])} · Inspection</title><style>
body{{font:16px/1.55 system-ui;color:#243331;background:#f3f3ed;max-width:980px;padding:4vw;margin:auto;overflow-wrap:anywhere}}
h1{{font-size:clamp(28px,4vw,48px);line-height:1.1;margin:.4em 0}}small,a{{color:#14604d}}
dl,.pair{{display:grid;gap:12px;grid-template-columns:1.8fr 1fr;align-items:center}}
dl{{grid-template-columns:1fr 1fr;background:white;padding:18px}}dd{{margin:0;font-weight:600}}
figure{{margin:1.5rem 0}}figcaption{{font-weight:600;padding-bottom:8px}}.shot{{position:relative}}
img,svg{{display:block;width:100%}}svg{{position:absolute;inset:0;stroke:#ffcd3c;fill:none;stroke-width:1.4}}
input:not(:checked)~figure svg{{display:none}}@media(max-width:620px){{.pair,dl{{grid-template-columns:1fr}}dd{{margin-bottom:9px}}}}
</style><body><small>PRIVATE INSPECTION · DRAFT · {esc(doc["place"])}</small>
<h1>{esc(doc["label"])}</h1><p>{esc(doc["object"])} · {doc["members"]:,} verified source rows</p>
<dl><dt>Room center · U / V / height</dt><dd>{vector(doc["roomM"])}</dd>
<dt>World center · X / Y / Z</dt><dd>{vector(doc["worldM"])}</dd>
<dt>Oriented extents · local U / V / height</dt><dd>{vector(doc["sizeM"])}</dd>
<dt>Yaw in room</dt><dd>{doc["yawDeg"]:.1f}°</dd></dl>
<p>These estimates describe selected splat centers. Survey projections are coarse. The box encloses visible cells with at least half their contribution from the selection.</p>
<input type="checkbox" id="boxes" checked> <label for="boxes">Show selection bounds</label>
{''.join(cards)}
<p>{capture} No photos or permissions included.</p>
<a href="inspection.json">Measurements, cameras and provenance</a></body></html>'''


def report(folder, key, label, capture):
    if not inventory.one_line(label):
        raise ValueError("use one visible label of up to 120 characters")
    doc = inventory.load()
    inventory.check(doc)
    entry = next((e for e in doc["objects"] if e["id"] == key), None)
    if not entry or "problem" in entry or entry["state"] == "look":
        raise ValueError("choose a current inventory ID with an intact shape")
    k = entry["place"]
    if capture and (k != 0 or len(inventory.scene.DEFS) != 1):
        raise ValueError("capture pairs require a single-place project")
    cloud = inventory.Cloud(k)
    mask = np.zeros(len(cloud.raw), bool)
    mask[inventory.members(cloud.points, inventory.read_shape(entry))] = True
    path = Path(inventory.scene.DEFS[k]["ply"])
    stat = path.stat()
    source = source_rows(path, cloud.raw, mask)
    center, size, yaw = inventory.box(cloud.points[mask])
    world = inventory.room_to_world(k, center)
    result = dict(format="splat-inspection", version=1, draft=True, approved=False, label=label,
                  object=key, place=inventory.scene.NAMES[k], members=len(source["rows"]),
                  roomM=center.round(6).tolist(), worldM=world.round(6).tolist(), sizeM=size.round(6).tolist(),
                  yawDeg=float(yaw), selectionState=entry["state"], views=pictures(folder, cloud, mask, entry, center),
                  provenance=dict(scanSha256=captureviews.digest(path), inventorySha256=doc.stamp,
                                  shapeDigest=entry["shape"]["digest"], sourceRowsSha256=inventory.digest(source["rows"]),
                                  frame=doc["places"][str(k)]["frame"]))
    if capture:
        result["capture"] = cameras(world)
    after = path.stat()
    if (doc.stamp != inventory.file_stamp() or stat.st_mtime_ns != after.st_mtime_ns
            or stat.st_ino != after.st_ino or stat.st_size != after.st_size):
        raise ValueError("inventory or scan changed during inspection")
    inventory.read_shape(entry)
    result["files"] = {f.name: captureviews.digest(f) for f in sorted(folder.glob("*.png"))}
    (folder/"inspection.json").write_text(json.dumps(result, indent=2, allow_nan=False)+"\n", encoding="utf8")
    (folder/"index.html").write_text(page(result), encoding="utf8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("id")
    parser.add_argument("--label", required=True)
    parser.add_argument("--capture", action="store_true")
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    dest = args.out.absolute()
    output = inventory.ROOT.resolve() / "out"
    if (not dest.resolve().is_relative_to(output) or dest.resolve() == output
            or dest.exists() or dest.is_symlink()):
        parser.error("choose a new report folder inside this project's out directory")
    try:
        dest.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
            folder = Path(tmp) / "report"
            folder.mkdir()
            report(folder, args.id, args.label, args.capture)
            if dest.exists():
                raise FileExistsError(dest)
            folder.rename(dest)
        print(dest / "index.html")
    except (KeyError, TypeError, ValueError, OSError, captureviews.CaptureError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
