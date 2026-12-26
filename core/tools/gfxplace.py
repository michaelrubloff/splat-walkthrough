"""Signed clearances from a graphic's mounting points to the captured surfaces, and the sheet that shows them.

gfxcover.py measures (measure) and gfxstills.py --placement draws (sheets). A row of tools/out/gfx/placement.jpg is one
piece: the frame with its outline (dashed where the scan covers it; a red contact point has no captured surface), the
same place enlarged without the outline, and a cut through the splats at its worst contact point, with the piece as a
line and the gap as an orange bar. The cut looks along the wall, so the wall is on the right.
Paint, routes and the lowest 0.12 m (CELL) of a standing piece are never dashed, even with something in front of them:
there the test cannot tell the ground from what covers the piece."""
import numpy as np

PATCH = 0.15  # m: radius of the scan patch whose plane gives the surface's normal
MIN_PATCH = 40  # splats in the patch, under which no plane is fitted
SPARSE = 100  # splats in the patch, under which a reading is only "about"
FLAT = 0.010  # m: the largest spread of the patch about its plane
MAX_SLANT = 60  # degrees between the mounting direction and the normal
BESIDE = 0.03  # m: a surface wholly to one side of the line and this far from it is beside the point, not under it
COLUMN = 0.05  # m: the steps in which a wall is followed across a piece's back
STEP = 0.04  # m: a larger change of depth between neighboring steps is the support's edge
BRIDGE = 0.3  # m: a longer stretch without the support ends it (as wallat.py)
COLUMN_SPLATS = 6
EDGE = 0.05  # m: a smaller overhang is not counted


def _direction(values):
    d = np.asarray(values, dtype=float)
    if d.shape != (3,) or not np.isclose(np.linalg.norm(d), 1):
        raise ValueError("contact direction must be a unit vector")
    return d


def _front(depth, opacity):
    """First sampled depth with a dense neighborhood, in a sorted layer."""
    # A sparse chain can bridge the entire probe. Count opacity over 1 cm
    # windows with prefix sums, without building a pairwise distance matrix.
    left = np.searchsorted(depth, depth - 0.005)
    right = np.searchsorted(depth, depth + 0.005, side="right")
    total = np.r_[0., np.cumsum(opacity, dtype=float)]
    density = total[right] - total[left]
    return float(depth[np.argmax(density >= density.max() / 4)])


def _probe(xyz, opacity, at, direction, near=-0.5, far=0.5):
    delta = xyz - at
    distance = np.einsum("ij,j->i", delta, direction)
    radial2 = np.einsum("ij,ij->i", delta, delta) - distance**2
    along = (distance >= near) & (distance <= far)
    for radius in (0.10, 0.20):
        indices = np.flatnonzero(along & (radial2 <= radius**2))
        if len(indices) >= 12:
            break
    else:
        return dict(gap=None, n=len(indices))

    order = indices[np.argsort(distance[indices])]
    layers = np.split(order, np.flatnonzero(np.diff(distance[order]) > 0.10) + 1)
    weights = [opacity[layer].sum() for layer in layers]
    minimum = max(weights) / 4
    fronts = [(_front(distance[layer], opacity[layer]), layer)
              for layer, weight in zip(layers, weights) if len(layer) >= 12 and weight >= minimum]
    if not fronts:
        return dict(gap=None, n=len(indices))
    gap, chosen = min(fronts, key=lambda pair: abs(pair[0]))
    offsets = distance[chosen] - gap
    skin = offsets[np.abs(offsets) <= 5 / 100]  # front five centimeters
    roughness = float(np.std(skin)) if len(skin) else 0.0
    near = distance[chosen][(offsets >= 0) & (offsets <= 5 / 100)]
    result = dict(gap=gap, n=len(chosen), roughness=roughness, by="ray", range=_spread(near, gap))
    if len(near) < MIN_PATCH:
        result["sparse"] = True
    # Keep the signed candidates in probe order even when the closest one
    # is the first hit. A rod may have penetrated a slab or stopped at a pipe.
    if len(fronts) > 1:
        result["surfaces"] = [front for front, _ in fronts]
    # A pipe may be on the viewer's side of both the mounting point and the wall.
    closer = [front for front, _ in fronts if front < gap]
    if closer:
        result["inFront"] = abs(max(closer))
    return result


def _limit(roughness):
    return max(0.03, 2 * float(roughness))


def _spread(depth, gap):
    low, high = np.percentile(depth, [10, 90])
    return [float(min(low, gap)), float(max(high, gap))]


def _square(xyz, opacity, at, direction, reading):
    """Replace a reading along the mounting line with the distance along the surface's own normal.

    A slanted surface spreads along the line inside the probe, by the radius times the tangent of the slant, and the
    front of that spread is not where the surface is. Too few splats, or no plane, leaves the reading as it is."""
    along = reading["gap"]
    for _ in range(4):  # move the patch to where the line meets the plane
        foot = at + along * direction
        patch = np.flatnonzero(np.einsum("ij,ij->i", xyz - foot, xyz - foot) <= PATCH**2)
        if len(patch) < MIN_PATCH:
            return
        points = xyz[patch]
        kept = np.ones(len(patch), dtype=bool)
        for _ in range(8):
            middle = points[kept].mean(axis=0)
            normal = np.linalg.svd(points[kept] - middle, full_matrices=False)[2][2]
            off = np.abs((points - middle) @ normal)
            kept = off <= max(FLAT, 2 * np.median(off))
        if normal @ direction < 0:
            normal = -normal
        cosine = float(normal @ direction)
        if kept.mean() < 0.65 or np.sqrt(np.mean(off[kept]**2)) > FLAT or cosine < np.cos(np.radians(MAX_SLANT)):
            return
        moved = float((middle - at) @ normal) / cosine
        if abs(moved) > 0.6:
            return
        settled = abs(moved - along) < 0.002
        along = moved
        if settled:
            break
    depth = (points[kept] - at) @ normal
    order = np.argsort(depth)
    gap = _front(depth[order], opacity[patch][kept][order])
    skin = depth[np.abs(depth - gap) <= 5 / 100]
    reading.update(gap=gap, roughness=float(np.std(skin)), by="normal", along=along, range=_spread(depth, gap),
                   slant=float(np.degrees(np.arccos(min(1, cosine)))), normal=normal.tolist())
    reading.pop("sparse", None)
    if len(patch) < SPARSE:
        reading["sparse"] = True


def _beside(xyz, at, direction, gap):
    """Whether what the probe read all lies to one side of the mounting line, as a rod past the edge of a deck."""
    delta = xyz - at
    distance = delta @ direction
    across = delta - np.outer(distance, direction)
    across = across[(np.abs(distance - gap) <= 0.10) & (np.einsum("ij,ij->i", across, across) <= 0.20**2)]
    middle = across.mean(axis=0)
    length = np.linalg.norm(middle)
    return length > BESIDE and float(np.percentile(across @ middle / length, 5)) > BESIDE


def _run(position, depth, opacity, start, half):
    """Follow one surface from a piece's middle to both of its ends. Returns the support's two edges and its depths."""
    edges, fronts = [0.0, 0.0], []
    for side in (-1, 1):
        last, reached = start, 0.0
        for k in range(int(np.ceil((half - 1e-9) / COLUMN))):
            near = k * COLUMN
            if near - reached > BRIDGE:
                break
            out = side * position
            column = np.flatnonzero((out >= near) & (out < min(near + COLUMN, half)) & (np.abs(depth - last) <= 0.10))
            if len(column) < COLUMN_SPLATS:
                continue
            column = column[np.argsort(depth[column])]
            front = _front(depth[column], opacity[column])
            if abs(front - last) > STEP:
                continue
            last = front
            fronts.append(front)
            reached = float(out[column][np.abs(depth[column] - front) <= STEP].max())
        edges[(side + 1) // 2] = reached
    return edges, fronts


def _support(xyz, opacity, points, direction, start):
    """How much of a flat back has the wall it hangs on behind it, following the wall outward from the middle."""
    at = {p["label"]: np.array(p["at"], dtype=float) for p in points}
    corners = ("top left", "top right", "bottom left", "bottom right")
    if not all(label in at for label in ("middle", *corners)):
        return None
    middle = at["middle"]
    right = (at["top right"] + at["bottom right"]) / 2 - middle
    up = (at["top left"] + at["top right"]) / 2 - middle
    w, h = np.linalg.norm(right), np.linalg.norm(up)
    if not w or not h:
        return None
    delta = xyz - middle
    x, y, depth = delta @ right / w, delta @ up / h, delta @ direction
    band = np.abs(y) <= h
    (left, end), fronts = _run(x[band], depth[band], opacity[band], start, w)
    if not fronts:
        return None
    band = (x >= -left) & (x <= end)
    (low, high), rows = _run(y[band], depth[band], opacity[band], start, h)
    if not rows:
        return None
    overhang = {side: float(value) for side, value in
                (("left", w - left), ("right", w - end), ("top", h - high), ("bottom", h - low)) if value > EDGE}
    width = left + end if "left" in overhang or "right" in overhang else 2 * w
    height = low + high if "top" in overhang or "bottom" in overhang else 2 * h
    beyond = [label for label in corners if any(side in label.split() for side in overhang)]
    return dict(overhang=overhang, backed=float(width * height / (4 * w * h)),
                backedGap=[float(min(fronts)), float(max(fronts))], beyond=beyond)


def _piece(item, world):
    contact = item["contact"]
    if "error" in contact:
        raise ValueError(contact["error"])
    mode, points = contact["mode"], contact["points"]
    result = dict(name=item["name"], mode=mode, points=[], gap=None)
    if mode == "free":
        return result
    if mode not in ("wall", "lie", "stand", "hang", "pin") or not points:
        raise ValueError("invalid mounting points for " + item["name"])
    directions = np.array([_direction(p.get("dir", contact["dir"])) for p in points])
    behind = contact.get("behind")

    # Crop once for all the probes, including the longer ray behind a callout.
    centers = np.array([p["at"] for p in points], dtype=float)
    ends = [centers - 0.5 * directions, centers + 0.5 * directions]
    if behind:
        back = _direction(behind["dir"])
        ends.extend([behind["at"], behind["at"] + 3 * back])
    ends = np.vstack(ends)
    if not np.isfinite(ends).all():
        raise ValueError("nonfinite contact position")
    lo, hi = ends.min(axis=0) - 0.35, ends.max(axis=0) + 0.35
    keep = world["op"] > 0.5
    for axis, low, high in zip(("x", "h", "z"), lo, hi):
        keep &= (world[axis] >= low) & (world[axis] <= high)
    xyz = np.column_stack([world[k][keep] for k in ("x", "h", "z")])
    opacity = world["op"][keep]
    if behind:
        result["behind"] = _probe(xyz, opacity, behind["at"], back, 0, 3)["gap"]
    for p, direction in zip(points, directions):
        at = np.array(p["at"], dtype=float)
        reading = _probe(xyz, opacity, at, direction)
        if reading["gap"] is not None and "surfaces" not in reading:
            _square(xyz, opacity, at, direction, reading)
            if (mode in ("hang", "stand") and abs(reading["gap"]) <= _limit(reading["roughness"])
                    and _beside(xyz, at, direction, reading["gap"])):
                reading = dict(gap=None, n=reading["n"], beside=True)
        if reading["gap"] is not None:
            reading["limit"] = _limit(reading["roughness"])
        result["points"].append(dict(label=p["label"], **reading))
    middle = result["points"][0]
    if mode == "wall" and middle["gap"] is not None:
        # With a pipe in front, follow whichever surface lies behind most of the piece.
        starts = middle.get("surfaces") or [middle.get("along", middle["gap"])]
        found = [_support(xyz, opacity, points, directions[0], start) for start in starts]
        support = max((s for s in found if s), key=lambda s: s["backed"], default=None)
        if support and support["overhang"]:
            for p in result["points"]:
                if p["label"] in support["beyond"]:
                    p["beyond"] = True  # what is behind this corner is not the piece's support
            del support["beyond"]
            result.update(support)
    measured = [p for p in result["points"] if p["gap"] is not None and "beyond" not in p]
    if measured:
        worst = max(measured, key=lambda p: abs(p["gap"]))
        result["worst"] = dict(label=worst["label"], gap=worst["gap"])
        if "overhang" in result:
            # The corners left are on one side only. The middle is where the piece was placed.
            chosen = [middle]
        else:
            chosen = measured if mode in ("wall", "lie") else [worst]
        result["gap"] = float(np.median([p["gap"] for p in chosen]))
        result["limit"] = _limit(np.median([p["roughness"] for p in chosen]))
        # How the reading was made, for the report.
        by = {p["by"] for p in chosen}
        result["by"] = by.pop() if len(by) == 1 else "mixed"
        if any("sparse" in p for p in chosen):
            result["sparse"] = True
            result["range"] = np.median([p["range"] for p in chosen], axis=0).tolist()
        if len(chosen) == 1 and chosen[0].get("slant", 0) >= 10:
            result["along"] = chosen[0]["along"]
    return result


def measure(items, world):
    results = []
    for item in items:
        if "contact" not in item:
            continue
        try:
            results.append(_piece(item, world))
        except Exception as error:
            results.append(dict(name=item["name"], error=str(error)))
    return results


# ---- the placement sheet ----
SHEET, COLUMN_W, GUTTER, ROWS = 1600, 528, 8, 4  # px, px, px, pieces a sheet
CUT, ACROSS = 0.15, 1.5  # m: half the thickness of the side cut, and its width
CELL, COVERED = 0.12, 3.0  # gfxcover.py's --cell and --min
LINE, BAR, DARK, MISSING = (60, 255, 140), (255, 150, 0), (0, 0, 0), (255, 60, 60)


def hidden(world, lens, points):
    """gfxcover.py's test for each point: more than COVERED of opacity in the cells its sight line crosses."""
    lens, points = np.asarray(lens, dtype=float), np.asarray(points, dtype=float)
    lo, hi = np.minimum(points.min(axis=0), lens) - 1, np.maximum(points.max(axis=0), lens) + 1
    dims = np.ceil((hi - lo) / CELL).astype(np.int64) + 1
    rays = []
    for p in points:
        length = float(np.linalg.norm(p - lens))
        t = np.arange(0.5, length - 0.5, CELL / 2) if length >= 1.2 else np.zeros(0)
        q = ((lens + np.outer(t, (p - lens) / (length or 1)) - lo) / CELL).astype(np.int64)
        rays.append(np.unique(np.ravel_multi_index(q.T, dims)))
    # Only the crossed cells are counted, so a long sight line needs no grid over the whole walk.
    cells = np.unique(np.concatenate(rays))
    if not len(cells):
        return np.zeros(len(points), dtype=bool)
    inside = np.ones(len(world["op"]), dtype=bool)
    for axis, low, high in zip(("x", "h", "z"), lo, hi):
        inside &= (world[axis] >= low) & (world[axis] <= high)
    xyz = np.column_stack([world[k][inside] for k in ("x", "h", "z")])
    ids = np.ravel_multi_index(((xyz - lo) / CELL).astype(np.int64).T, dims)
    slot = np.minimum(np.searchsorted(cells, ids), len(cells) - 1)
    hit = cells[slot] == ids
    opacity = np.bincount(slot[hit], weights=world["op"][inside][hit], minlength=len(cells))
    return np.array([opacity[np.searchsorted(cells, ray)].sum() > COVERED for ray in rays])


def crop_box(box, frame, cell):
    """The outline's box with a quarter of its size added on each side, in the cell's shape, inside the frame. It is
    never so small that the cell enlarges it more than three times."""
    x0, y0, x1, y1 = box
    width, height = max(1.5 * (x1 - x0), cell[0] / 3), max(1.5 * (y1 - y0), cell[1] / 3)
    width, height = max(width, height * cell[0] / cell[1]), max(height, width * cell[1] / cell[0])
    out = []
    for low, high, size, limit in ((x0, x1, width, frame[0]), (y0, y1, height, frame[1])):
        size = min(limit, int(np.ceil(size)))
        start = int(min(max(0, round((low + high - size) / 2)), limit - size))
        out.append((start, start + size))
    return out[0][0], out[1][0], out[0][1], out[1][1]


def shown_point(item):
    """The contact point the side cut goes through: a rod, foot or pin that reaches nothing, else the worst one."""
    points = item["points"]
    if item["mode"] in ("hang", "stand", "pin"):
        for p in points:
            if p["gap"] is None:
                return p
    worst = (item.get("worst") or {}).get("label")
    return next((p for p in points if p["label"] == worst), points[0])


def caption(item):
    parts = [item["name"], f"frame {item['frame']}"]
    if item["mode"] == "free":
        parts.append("free standing, no gap to measure")
    else:
        shown, worst = shown_point(item), item.get("worst")
        if shown["gap"] is None:
            parts.append(f"no surface at {shown['label']}")
        if worst:
            limit = next((p["limit"] for p in item["points"] if p["label"] == worst["label"] and "limit" in p), item["limit"])
            gap = "0.00" if abs(worst["gap"]) < 0.005 else f"{worst['gap']:+.2f}"
            parts.append(f"gap {gap} m at {worst['label']} (limit {limit:.2f} m)")
        if "surfaces" in shown:
            parts.append("surface uncertain")
    if item.get("overhang"):
        parts.append("overhangs " + ", ".join(f"{v:.2f} m {side}" for side, v in item["overhang"].items()))
    if item.get("endBlurShare") is not None:
        parts.append(f"blur at its softest end {100 * item['endBlurShare']:.1f} % of the capitals")
    if item["kind"] == "festoon":
        parts.append("outline follows the cable at rest")
    elif item["kind"] == "lantern":
        parts.append("outline shows the lantern at rest")
    elif item.get("approximate"):
        parts.append("outline approximate: its width is an estimate")
    if item["kind"] == "neon":
        parts.append("outline is the lettering, not its backing")
    return "   ".join(parts)


def _wrap(text, font):
    """A caption's lines, broken only between its parts."""
    lines = []
    for part in text.split("   "):
        if lines and font.getlength(lines[-1] + "   " + part) <= SHEET - 16:
            lines[-1] += "   " + part
        else:
            lines.append(part)
    return lines


def _stroke(draw, lines, dashed=None):
    """Polylines in two thin lines, dark under bright. dashed[i][j] breaks the piece from point j to point j + 1."""
    strokes = []
    for i, line in enumerate(lines):
        phase = 0.0
        for j, (a, b) in enumerate(zip(line, line[1:])):
            a, b = np.asarray(a, dtype=float), np.asarray(b, dtype=float)
            if dashed is None or not dashed[i][j]:
                strokes.append((a, b))
                continue
            length, at = float(np.linalg.norm(b - a)), 0.0
            while at < length:  # 5 px on, 5 px off, carried on from one piece to the next
                on = phase % 10 < 5
                step = min(length - at, 5 - phase % 5)
                if on:
                    strokes.append((a + (b - a) * at / length, a + (b - a) * (at + step) / length))
                at, phase = at + step, phase + step
    for width, color in ((4, DARK), (2, LINE)):
        for a, b in strokes:
            draw.line([*a, *b], fill=color, width=width)


def _paste(cell, image):
    """An image in the middle of its cell, as large as fits, enlarged three times at most. Returns where and the scale."""
    from PIL import Image
    scale = min(cell.width / image.width, cell.height / image.height, 3)
    image = image.resize((max(1, round(image.width * scale)), max(1, round(image.height * scale))), Image.Resampling.LANCZOS)
    corner = (cell.width - image.width) // 2, (cell.height - image.height) // 2
    cell.paste(image, corner)
    return np.array(corner), scale


def _say(cell, text):
    from PIL import ImageDraw, ImageFont
    font = ImageFont.load_default(size=16)
    draw = ImageDraw.Draw(cell)
    draw.text((cell.width / 2, cell.height / 2), text, font=font, fill="white", anchor="mm", stroke_width=2, stroke_fill="black")


def _side_cut(cell, item, world):
    from PIL import Image, ImageDraw, ImageFont
    if item["mode"] == "free":
        return _say(cell, "Free standing: nothing to touch")
    shown = shown_point(item)
    contact = next(p for p in item["contacts"] if p["label"] == shown["label"])
    at = np.array(contact["at"], dtype=float)
    normal = np.array(shown.get("normal") or contact.get("dir", item["dir"]), dtype=float)
    # An upright plane along the way the piece faces. A wall or a pin's surface is cut square to itself, so the bar
    # shows the gap's full length.
    axis = normal if item["mode"] in ("wall", "pin") else np.zeros(3)
    if np.hypot(axis[0], axis[2]) < 0.3:
        axis = -np.array(item["facing"], dtype=float) if item.get("facing") else at - np.array(item["lens"], dtype=float)
    axis = np.array([axis[0], 0, axis[2]])
    length = np.linalg.norm(axis)
    axis = axis / length if length > 1e-6 else np.array([1., 0, 0])
    side = np.array([-axis[2], 0, axis[0]])
    end = at + shown["gap"] * normal if shown["gap"] is not None else None
    center = at if end is None else (at + end) / 2
    scale = cell.width / ACROSS

    def pixel(p):
        d = np.asarray(p, dtype=float) - center
        return np.array([cell.width / 2 + scale * (d @ axis), cell.height / 2 - scale * d[1]])

    reach = np.hypot(ACROSS / 2, cell.height / scale / 2) + CUT
    near = world["op"] > 0.5  # the splats the gap was measured on
    for key, value in zip(("x", "h", "z"), center):
        near &= np.abs(world[key] - value) <= reach
    delta = np.column_stack([world[k][near] for k in ("x", "h", "z")]) - center
    depth = np.abs(delta @ side)
    order = np.argsort(-depth)  # the nearest to the plane on top
    order = order[depth[order] <= CUT]
    x = np.floor(cell.width / 2 + scale * (delta[order] @ axis)).astype(int)
    y = np.floor(cell.height / 2 - scale * delta[order, 1]).astype(int)
    color = (255 * np.clip(world["col"][near][order], 0, 1)).round().astype(np.uint8)
    picture = np.full((cell.height, cell.width, 3), 112, dtype=np.uint8)  # gray, so white tile and dark steel both show
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            inside = (x + dx >= 0) & (x + dx < cell.width) & (y + dy >= 0) & (y + dy < cell.height)
            picture[(y + dy)[inside], (x + dx)[inside]] = color[inside]
    cell.paste(Image.fromarray(picture))
    draw = ImageDraw.Draw(cell)

    lines = []
    if item.get("kind") == "festoon":
        # Show the bolt entering its support and the cable leaving it.
        lines.append([at + 0.06 * normal, at - 0.03 * normal])
        lines.extend(item["world"])
    elif item.get("face"):
        a, b, c, d = np.array(item["face"], dtype=float)  # top left, top right, bottom left, bottom right
        turn = (b - a) @ side
        if abs(turn) > 0.2 * np.linalg.norm(b - a):
            s = min(1, max(0, (at - a) @ side / turn))
            top, bottom = a + s * (b - a), c + s * (d - c)
            if item.get("kind") == "lantern":
                lines.append([at, top])
            elif item["mode"] == "wall":  # its back, which the gap is measured from
                back = ((at - top) @ axis) * axis
                top, bottom = top + back, bottom + back
            else:
                t = (at - top) @ (bottom - top) / ((bottom - top) @ (bottom - top) or 1)
                joint = top + min(1, max(0, t)) * (bottom - top)
                # A rod or post runs straight up from its contact point, then across to the face.
                lines.append([joint, at] if item["mode"] == "pin" else [joint, np.array([at[0], joint[1], at[2]]), at])
            lines.append([top, bottom])
        else:  # its face lies along the cut, as a blade's
            lines += [[a, b, d, c, a], [min(((a + c) / 2, (b + d) / 2), key=lambda p: np.linalg.norm(p - at)), at]]
    else:
        lines.append([at - 0.3 * axis, at + 0.3 * axis])  # paint and routes lie flat
    _stroke(draw, [[pixel(p) for p in line] for line in lines])
    if end is not None:
        p, q = pixel(at), pixel(end)
        along = (q - p) / (np.linalg.norm(q - p) or 1)
        tick = 7 * np.array([-along[1], along[0]])
        bar = [(p, q), (p - tick, p + tick), (q - tick, q + tick)]
        for a, b in bar:
            draw.line([*a, *b], fill=DARK, width=5)
        for a, b in bar:
            draw.line([*a, *b], fill=BAR, width=2)
    else:
        draw.ellipse([*(pixel(at) - 5), *(pixel(at) + 5)], fill=MISSING, outline=DARK)
    font = ImageFont.load_default(size=14)
    x, y = 10, cell.height - 12
    draw.line([x, y, x + 0.1 * scale, y], fill=DARK, width=6)
    draw.line([x + 1, y, x + 0.1 * scale - 1, y], fill="white", width=2)
    draw.text((x + 0.1 * scale + 8, y), "0.1 m", font=font, fill="white", anchor="lm", stroke_width=2, stroke_fill="black")
    if not len(order):
        _say(cell, "No captured surface here")


def _row(item, size, image, world, height):
    from PIL import Image, ImageDraw
    cells = [Image.new("RGB", (COLUMN_W, height), "#181818") for _ in range(3)]
    with Image.open(image) as still:
        still = still.convert("RGB")
    to_still = np.array(still.size) / size
    lines = [np.array(line, dtype=float) * to_still for line in item["outline"]]
    corner, scale = _paste(cells[0], still)
    if lines:
        covered = None
        if item["mode"] != "lie":  # as in gfxcover.py, a sight line that grazes the ground hits the ground itself
            joints = [np.array(line, dtype=float) for line in item["world"]]
            middles = [(p[:-1] + p[1:]) / 2 for p in joints]
            points = np.concatenate(middles)
            covered = hidden(world, item["lens"], points)
            if item["mode"] == "stand":  # nor does its foot, within a cell of the ground, tell
                covered &= points[:, 1] > max(c["at"][1] for c in item["contacts"]) + CELL
            covered = np.split(covered, np.cumsum([len(m) for m in middles])[:-1])
        draw = ImageDraw.Draw(cells[0])
        _stroke(draw, [corner + scale * line for line in lines], covered)
        read = {p["label"]: p["gap"] is not None for p in item["points"]}
        for contact in item["contacts"]:
            if contact["pixel"] is not None:
                p = corner + scale * np.array(contact["pixel"]) * to_still
                draw.ellipse([*(p - 3), *(p + 3)], fill=LINE if read.get(contact["label"]) else MISSING, outline=DARK)
        every = np.concatenate(lines)
        box = np.clip([*every.min(axis=0), *every.max(axis=0)], 0, [*still.size, *still.size])
        _paste(cells[1], still.crop(crop_box(box, still.size, cells[1].size)))
    else:
        _say(cells[1], "Its outline is out of view here")
    _side_cut(cells[2], item, world)
    return cells


def sheets(data, images, world):
    """The placement sheets for tools/out/gfx/placement.json, from stills by frame. A piece that cannot be drawn is
    left out and named in the messages."""
    from PIL import Image, ImageDraw, ImageFont
    size = np.array(data["size"], dtype=float)
    if size.shape != (2,) or not (size > 0).all():
        raise ValueError("the film's frame size is missing")
    height = int(min(640, max(240, round(COLUMN_W * size[1] / size[0]))))
    font = ImageFont.load_default(size=17)
    rows, messages = [], []
    for item in data["items"]:
        try:
            if item["frame"] not in images:
                raise ValueError(f"no still of frame {item['frame']} with graphics")
            text = _wrap(caption(item), font)
            rows.append((_row(item, size, images[item["frame"]], world, height), text))
        except Exception as error:
            messages.append(f"placement sheet leaves out {item.get('name')}: " + " ".join(str(error).split()))
    made = []
    for first in range(0, len(rows), ROWS):
        page = rows[first:first + ROWS]
        full = height + 14 + 22 * max(len(text) for _, text in page)
        sheet = Image.new("RGB", (SHEET, full * len(page)), "#181818")
        draw = ImageDraw.Draw(sheet)
        for i, (cells, text) in enumerate(page):
            for column, cell in enumerate(cells):
                sheet.paste(cell, (column * (COLUMN_W + GUTTER), i * full))
            draw.multiline_text((8, i * full + height + 5), "\n".join(text), font=font, fill="white")
        made.append(sheet)
    return made, messages
