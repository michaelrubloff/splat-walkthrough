"""Measure a scan in the same levelled room coordinates as the camera and QA tools."""
import json
import math
from pathlib import Path
import subprocess
import re
import tempfile

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation

from . import config, morphlab_menu, proc, workspace
from .result import check


def run_tool(p, name, *args, place=None):
    options = ["--place", str(place)] if place is not None else []
    ran = subprocess.run(proc.python_cmd(f"tools/{name}.py", *args, *options), cwd=p, env=proc.child_env(),
                         capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=600)
    if ran.returncode:
        raise ValueError(f"{name} failed: {(ran.stderr or ran.stdout)[-400:].strip()}")
    return ran.stdout


def ply_vertices(path):
    """Map the scalar float vertices without loading the capture into memory."""
    with Path(path).open("rb") as stream:
        header = []
        for _ in range(2048):
            line = stream.readline(4096)
            if not line:
                raise ValueError("Truncated PLY header.")
            header.append(line.decode("ascii").strip())
            if header[-1] == "end_header":
                break
        else:
            raise ValueError("PLY header is too large.")
        offset = stream.tell()
    if "format binary_little_endian 1.0" not in header:
        raise ValueError("Use a binary little-endian 3DGS PLY.")
    fields = []
    count = 0
    for line in header:
        if line.startswith("element vertex "):
            count = int(line.split()[-1])
        elif count and line.startswith("element "):
            break
        elif count and line.startswith("property "):
            _, kind, name = line.split()
            if kind not in ("float", "float32"):
                raise ValueError("Convert the file to an uncompressed float 3DGS PLY.")
            fields.append(name)
    if not count:
        raise ValueError("The PLY has no vertices.")
    if Path(path).stat().st_size < offset + 4*count*len(fields):
        raise ValueError("The PLY is shorter than its header says, as after an interrupted download or export. "
                         "Export or download the file again.")
    return np.memmap(path, dtype="<f4", mode="r", offset=offset, shape=(count, len(fields))), fields


def _points(path):
    # Read at most 200k opaque splats for fitting. The core builds the full clearance map.
    table, fields = ply_vertices(path)
    global _thinning
    _thinning = max(1, math.ceil(len(table) / 200000))
    rows = table[::_thinning]
    points = rows[:, [fields.index(k) for k in "xyz"]].astype(float)
    rgb = np.clip(.5 + .2820948 * rows[:, [fields.index(f"f_dc_{k}") for k in range(3)]], 0, 1)
    keep = np.isfinite(points).all(axis=1) & np.isfinite(rgb).all(axis=1) & (rows[:, fields.index("opacity")] > 0)
    if keep.sum() < 64:
        raise ValueError("The scan needs at least 64 opaque splats to fit a room.")
    return points[keep], rgb[keep]


PER_KIND = 4
_thinning = 1


def _floor_normal(sample, triples, axis):
    """Best-supported boundary plane whose normal is near the given capture axis, and its support."""
    vectors = np.cross(triples[:,1]-triples[:,0],triples[:,2]-triples[:,0])
    lengths = np.linalg.norm(vectors,axis=1)
    valid = (lengths>1e-8) & (abs(vectors[:,axis])>.70*lengths)
    normals = vectors[valid]/lengths[valid,None]
    if not len(normals):
        return None, 0
    normals *= np.sign(normals[:,axis,None])
    offsets = np.sum(triples[valid,0]*normals,axis=1)
    band = np.linalg.norm(np.ptp(np.quantile(sample,[.02,.98],axis=0),axis=0)) * .003
    # Interior planes, for example a tabletop, must not set the floor height.
    heights = sample @ normals.T
    lo,higher = np.quantile(heights,[.03,.97],axis=0)
    edge = abs(offsets - .5*(lo+higher)) > .38*(higher-lo)
    support = np.where(edge,(abs(heights-offsets) < band).sum(axis=0),0)
    best = int(np.argmax(support))
    return normals[best], int(support[best])


def _boundary_planes(heights, band):
    # Search for concentrated planes on both sides, ignoring the outermost floaters.
    ordered = np.sort(heights)
    lower = np.quantile(ordered, np.linspace(.02, .20, 37), method="nearest")
    upper = np.quantile(ordered, np.linspace(.98, .80, 37), method="nearest")
    middle = (lower[0] + upper[0]) / 2
    planes = []
    # A densely scanned floor can occupy both percentile bands; compare opposite sides of the room.
    for candidates in (lower[lower <= middle], upper[upper >= middle]):
        left = ordered.searchsorted(candidates - band)
        right = ordered.searchsorted(candidates + band, side="right")
        best = (right - left).argmax()
        planes.append((np.median(ordered[left[best]:right[best]]), right[best] - left[best]))
    return planes


AMBIGUOUS_ORIENTATION = "kept the capture's axis (ambiguous)"


def _orientation(h, low, high, low_votes, high_votes, band, upside_down, metric, ceiling_height_m):
    if upside_down is not None:
        return upside_down, "set by upside_down"
    if high_votes > 2 * low_votes or low_votes > 2 * high_votes:
        return high_votes > low_votes, "plane support"
    if high_votes != low_votes:
        # Furniture can confirm a leaning plane vote. Overhead ducts alone cannot flip a room.
        units_per_metre = 1 if metric else (high - low) / (ceiling_height_m or 2.6)
        near = max(.1 * units_per_metre, 2 * band)
        far = min(units_per_metre, .45 * (high - low))
        low_inside = np.count_nonzero((h > low + near) & (h < low + far))
        high_inside = np.count_nonzero((h < high - near) & (h > high - far))
        low_support, high_support = low_votes * low_inside, high_votes * high_inside
        if high_votes > low_votes and high_support > 2.5 * low_support:
            return True, "plane and furniture"
        if low_votes > high_votes and low_support > 2.5 * high_support:
            return False, "plane and furniture"
    return False, AMBIGUOUS_ORIENTATION


def _fit(points, up_axis=None, upside_down=None, metric=False, ceiling_height_m=None):
    """Find supported parallel floor planes, including upside-down camera reconstructions.
    up_axis: 'x', 'y' or 'z' to name the capture's vertical axis; None picks it from the scan."""
    rng = np.random.default_rng(174)
    sample = points[rng.choice(len(points), min(4500,len(points)),replace=False)]
    triples = sample[rng.integers(0,len(sample),(2000,3))]
    band = np.linalg.norm(np.ptp(np.quantile(sample,[.02,.98],axis=0),axis=0)) * .003
    if up_axis:
        normal, _ = _floor_normal(sample, triples, "xyz".index(up_axis))
    else:
        # Captures come Y-up or Z-up depending on the tool that made them. A floor is a supported plane
        # across the scan's shortest direction. Detailed walls can hold more splats than a plain floor,
        # so support is divided by the squared extent along the normal. Y is the convention the rest of
        # the toolchain expects, and another axis replaces it only when it scores three times higher.
        extent = np.ptp(np.quantile(sample,[.01,.99],axis=0),axis=0)
        normal, score = None, 0.
        for axis, weight in ((1,3.),(0,1.),(2,1.)):
            candidate, support = _floor_normal(sample, triples, axis)
            if candidate is not None and weight*support/max(extent[axis],1e-9)**2 > score:
                normal, score = candidate, weight*support/max(extent[axis],1e-9)**2
    if normal is None:
        raise ValueError("Could not identify a floor plane. Call survey_scan again with up_axis x, y or z.")
    h = points @ normal
    (low, low_votes), (high, high_votes) = _boundary_planes(h, band)
    inverted, rule = _orientation(h, low, high, low_votes, high_votes, band, upside_down, metric, ceiling_height_m)
    if inverted:
        normal, h, peak = -normal, -h, -high
    else:
        peak = low
    floor_points = points[abs(h-peak) < 2*band]
    if len(floor_points)>12:
        _, axes = np.linalg.eigh(np.cov(floor_points.T))
        fit = axes[:,0]
        if abs(fit@normal)>.99:
            normal = fit*np.sign(fit@normal)
    rotation, _ = Rotation.align_vectors([[0., 1., 0.]], [normal])
    p = rotation.apply(points)
    floor = float(np.median(floor_points @ normal)) if len(floor_points) else float(np.quantile(p[:,1],.01))
    ceiling = float(np.quantile(p[:,1],.99))
    if ceiling - floor <= 1e-6:
        raise ValueError("The fitted floor and ceiling coincide.")
    xz = p[:, [0,2]]
    sample = xz[::max(1,len(xz)//10000)]
    best = None
    for angle in np.deg2rad(np.arange(0, 90, 1.)):
        a = np.array([np.cos(angle), np.sin(angle)])
        n = np.array([-a[1], a[0]])
        uv = np.column_stack([sample @ a, sample @ n])
        lo, hi = np.quantile(uv, [.01,.99], axis=0)
        area = np.prod(hi - lo)
        if best is None or area < best[0]:
            best = area, a, n, lo, hi
    _, a, n, lo, hi = best
    if hi[1]-lo[1] > hi[0]-lo[0]:
        a, n = n, -a
    uv = np.column_stack([xz @ a, xz @ n])
    lo, hi = np.quantile(uv, [.01,.99], axis=0)
    # Bound the room at supported wall bands. Exterior floaters and open doors can
    # extend percentile bounds well beyond its actual walls.
    mid = (lo + hi)/2
    size = hi - lo
    interior_h = (p[:,1] > floor + .1*(ceiling-floor)) & (p[:,1] < ceiling - .12*(ceiling-floor))
    for axis in (0,1):
        for side in (-1,1):
            outer = side*(uv[:,axis]-mid[axis])/size[axis]
            sel = interior_h & (outer>.21) & (outer<.55)
            if sel.sum()<40:
                continue
            vals = uv[sel,axis]
            counts, bins = np.histogram(vals,bins=40)
            peaks = np.where((counts == ndimage.maximum_filter1d(counts,5)) & (counts>.28*counts.max()))[0]
            for index in (peaks if side<0 else peaks[::-1]):
                points_in_bin = sel & (uv[:,axis]>=bins[index]) & (uv[:,axis]<=bins[index+1])
                spread = np.ptp(np.percentile(uv[points_in_bin,1-axis],[5,95]))
                if spread < .15*size[1-axis]:
                    continue
                boundary = np.median(uv[points_in_bin,axis])
                (lo if side<0 else hi)[axis] = boundary
                break
    return rotation, floor, ceiling, a, n, lo, hi, rule


def _captured(points, rotation):
    """Mask of the splats in the densely captured place, or None when that is the whole scan.
    A room scanned with its windows and doors open carries a thin shell of garden or street many times
    its own size. Fitting a room to all of it puts the walls outdoors, so the place is taken to be the
    largest connected patch of floor area where the splats are dense."""
    xz = rotation.apply(points)[:, [0,2]]
    lo, hi = np.quantile(xz, [.01,.99], axis=0)
    cell = math.sqrt(max(np.prod(hi-lo), 1e-12)/2500)
    index = np.floor((xz-lo)/cell).astype(int)
    shape = np.ceil((hi-lo)/cell).astype(int)+1
    inside = ((index >= 0) & (index < shape)).all(axis=1)
    counts = np.zeros(shape)
    np.add.at(counts, tuple(index[inside].T), 1)
    counts = ndimage.uniform_filter(counts, 3)
    if not (counts > 0).any():
        return None
    dense = ndimage.binary_closing(counts > .15*np.quantile(counts[counts > 0], .98), iterations=2)
    labels, found = ndimage.label(dense, structure=np.ones((3,3)))
    if not found:
        return None
    sizes = np.bincount(labels.ravel())[1:]
    place = ndimage.binary_dilation(labels == 1+sizes.argmax(), iterations=2)
    # A room that fills a quarter of the scan's footprint or more is bounded well by its own wall bands.
    if place.sum() > .25*np.prod(shape):
        return None
    mask = np.zeros(len(points), bool)
    mask[inside] = place[tuple(index[inside].T)]
    # Only a place that holds most of the splats is the subject. A long hall with one busy end is not cropped.
    return mask if mask.mean() > .7 else None


PALETTE = {"black": (0,0,0), "grey": (.5,.5,.5), "white": (.95,.95,.95), "red": (.9,.1,.1),
           "orange": (.95,.48,.08), "yellow": (.95,.9,.1), "green": (.1,.63,.2), "blue": (.1,.2,.9),
           "purple": (.55,.15,.65), "pink": (.95,.55,.7), "brown": (.4,.23,.12), "cyan": (.15,.8,.8)}


def _candidate(kind, uvh, colour, width, height, wall=None):
    u,v,y = np.median(uvh, axis=0)
    nearest = cKDTree(uvh).query(uvh[::max(1,len(uvh)//500)], k=2)[0][:,1]
    spacing = np.median(nearest[np.isfinite(nearest)]) if len(uvh) > 1 else 0.
    # The survey reads every _thinning-th splat. On a surface that widens the measured spacing by the
    # square root of the thinning, so undo it before turning spacing into a viewing distance.
    spacing /= math.sqrt(_thinning)
    near = max(.6, spacing * 960 / (2 * math.tan(math.radians(32))))
    rgb = np.median(colour, axis=0)
    name = min(PALETTE, key=lambda k: np.linalg.norm(rgb - PALETTE[k]))
    return dict(kind=kind, u=round(float(u),3), v=round(float(v),3), y=round(float(y),3),
                width_m=round(float(width),2), height_m=round(float(height),2), colour=name, wall=wall,
                near_limit_m=round(float(near),2), name=None)


def _regions(mask):
    labels, _ = ndimage.label(mask, structure=np.ones((3,3)))
    return labels, ndimage.find_objects(labels)


def _objects(uvh, rgb, a, n, center, dims, cl):
    occ = np.array(cl["occ"])
    result = []
    u, v, h = uvh.T
    xz = center + u[:,None]*a + v[:,None]*n
    ix = np.clip(((xz[:,0]-cl["X0"])/cl["RES"]).astype(int), 0, occ.shape[1]-1)
    iz = np.clip(((xz[:,1]-cl["Z0"])/cl["RES"]).astype(int), 0, occ.shape[0]-1)
    elevated = (h > .2) & (h < min(2.2,dims[2]-.2))
    density = np.zeros_like(occ, dtype=int)
    np.add.at(density,(iz[elevated],ix[elevated]),1)
    # Thin surfaces fragment in the route planner's conservative high-density mask.
    # Grow connected pieces using measured elevated splats; keep the planner's obstacles.
    mask = occ | (density >= 2)
    labels, boxes = _regions(ndimage.binary_closing(mask, iterations=2))
    nearest = ndimage.maximum_filter(labels, size=5)[iz,ix]
    for label, box in enumerate(boxes,1):
        if box is None:
            continue
        sel = (nearest == label) & (h > .12) & (h < dims[2]-.15)
        if sel.sum() < 15:
            continue
        low, high = np.quantile(uvh[sel], [.02,.98], axis=0)
        if any(low[:2] < -.5*dims[:2]+.13) or any(high[:2] > .5*dims[:2]-.13):
            continue
        width = max((high-low)[:2])
        if .30 <= width <= 3.:
            result.append(_candidate("object", uvh[sel], rgb[sel], width, high[2], None))
    return result


def _wall_candidates(uvh, rgb, dims, axis, side, counts, edges):
    fixed = side * dims[axis] / 2
    along_axis = 1-axis
    wall = "UV"[axis] + ("+" if side == 1 else "-")
    select = (abs(uvh[:,axis]-fixed)<.12) & (uvh[:,2]>.08) & (uvh[:,2]<dims[2]-.08)
    q, color = uvh[select], rgb[select]
    if len(q) < 30:
        return []
    result = []
    other = dims[along_axis]
    nbins = max(2, int(np.ceil(other/.15)))
    ny = max(2, int(np.ceil(dims[2]/.15)))
    x = np.clip(((q[:,along_axis]/other+.5)*nbins).astype(int),0,nbins-1)
    y = np.clip((q[:,2]/dims[2]*ny).astype(int),0,ny-1)
    count = np.zeros((ny,nbins))
    acc = np.zeros((ny,nbins,3))
    np.add.at(count, (y,x), 1)
    np.add.at(acc, (y,x), color)
    feature = (count > 0) & (np.linalg.norm(acc / np.maximum(1,count[:,:,None]) - np.median(color, axis=0),axis=2) > .31)
    labels, boxes = _regions(ndimage.binary_closing(feature, iterations=1) & ndimage.maximum_filter(feature, size=3))
    for label, box in enumerate(boxes,1):
        s = (labels[y,x] == label)
        if s.sum() < 6:
            continue
        w, h = np.ptp(q[s][:,[along_axis,2]], axis=0)
        if w >= .4 and h >= .18 and w < .85*other:
            result.append(_candidate("wall-feature", q[s], color[s], w, h, wall))
    # A door is a contiguous low-density stretch bracketed by wall on both sides.
    density = np.asarray(counts)[:,1:3].sum(axis=1)
    if np.count_nonzero(density) > len(density)*.35:
        sparse = density < max(.5, np.median(density[density>0])*.08)
        start = None
        for i, empty in enumerate([*sparse, False]):
            if empty and start is None:
                start = i
            elif not empty and start is not None:
                width = edges[i] - edges[start]
                if start > 0 and i < len(density) and .6 <= width <= 3.5:
                    p = [0.,0.,min(1.05,dims[2]/2)]
                    p[axis], p[along_axis] = fixed, (edges[start]+edges[i])/2
                    row = _candidate("opening", np.array([p]), np.array([[.5,.5,.5]]), width, min(2.1,dims[2]), wall)
                    result.append(row)
                start = None
    return result


def standoff(project, subject, room, distance=None, place=0):
    """Choose an interior, clear grid cell from which to see a measured subject."""
    scenes = json.loads((project/"src/scene.json").read_text(encoding="utf-8"))
    frame = [scenes, *scenes.get("places",[])][place]["room"]
    suffix = f"_{place}" if place else ""
    with np.load(project/f"tools/out/clearance{suffix}.npz") as grid:
        clear = grid["clear"][::3,::3]
        i,j = np.indices(clear.shape)
        x = grid["X0"] + (j*3+.5)*grid["RES"] - frame["C"][0]
        z = grid["Z0"] + (i*3+.5)*grid["RES"] - frame["C"][1]
    u = x*frame["A"][0] + z*frame["A"][1]
    v = x*frame["N"][0] + z*frame["N"][1]
    inside = (abs(u)<room["length_m"]/2-.24) & (abs(v)<room["width_m"]/2-.24) & (clear>.32)
    # near_limit_m is measured on a thinned sample of the scan, so on a large scan it runs to 10 m or
    # more and would put every standing position in a far corner. 4 m is the most a default stands back.
    target = min(4.,max(1.8,subject["near_limit_m"]+.3)) if distance is None else distance
    dist = np.hypot(u-subject["u"],v-subject["v"])
    ok = inside & (dist>.6)
    if not ok.any():
        raise ValueError("No clear standing position for this subject.")
    # Stand on the largest connected stretch of open floor when it offers a position, so that every
    # subject's standing position can be walked to from the others. A pocket of clear floor enclosed by
    # furniture is otherwise as good a place to stand as any.
    labels, count = ndimage.label(inside, structure=np.ones((3,3)))
    if count > 1:
        main = labels == 1+np.bincount(labels[labels>0]-1).argmax()
        if (ok & main).any():
            ok &= main
    # Equal-distance ties favour clearance and looking out from the middle of the room.
    score = abs(dist-target) + .12*np.hypot(u,v) - .18*np.minimum(1.,clear)
    k = np.unravel_index(np.where(ok,score,np.inf).argmin(),score.shape)
    return [round(float(u[k]),3),round(float(v[k]),3)]


def validate_size(ceiling_height_m=None, longest_wall_m=None, size=None, up_axis=None, *, prefix=""):
    measurements = (ceiling_height_m, longest_wall_m)
    choice = morphlab_menu.match_name(size, ("as captured", "assume 2.6 m ceiling"))
    if (any(v is not None and (type(v) not in (int, float) or not math.isfinite(v) or v <= 0)
            for v in measurements) or (size is not None and choice is None)
            or sum(v is not None for v in (*measurements, size)) > 1):
        raise ValueError(f"Choose at most one of {prefix}ceiling_height_m or {prefix}longest_wall_m "
                         f"(positive metres), or {prefix}size set to 'as captured' or 'assume 2.6 m ceiling'.")
    if isinstance(up_axis, str):
        up_axis = up_axis.strip() or None
        if up_axis is not None:
            up_axis = re.sub(r"[\s_]+", "", up_axis).casefold()
    if up_axis not in (None, "x", "y", "z"):
        raise ValueError(f"Choose x, y or z without a sign for {prefix}up_axis, or omit it for automatic detection. "
                         f"Set {prefix}upside_down to true for negative up or false for positive up.")
    return choice, up_axis


def _floor_coverage(grid, center, a, n, half):
    clear = grid["clear"]
    i, j = np.ogrid[:clear.shape[0], :clear.shape[1]]
    x = grid["X0"] + (j + .5) * grid["RES"] - center[0]
    z = grid["Z0"] + (i + .5) * grid["RES"] - center[1]
    walkable = ((clear >= .32) & (abs(a[0]*x + a[1]*z) < half[0]) & (abs(n[0]*x + n[1]*z) < half[1]))
    return np.count_nonzero(walkable & (grid["floorcnt"] > 0)) / max(1, np.count_nonzero(walkable))


def run(project, ceiling_height_m=None, longest_wall_m=None, place=None, up_axis=None, size=None, upside_down=None):
    size, up_axis = validate_size(ceiling_height_m, longest_wall_m, size, up_axis)
    project = Path(project)
    cfg = json.loads((project / "src/scene.json").read_text(encoding="utf-8"))
    places = [cfg,*cfg.get("places",[])]
    index = int(place) if place is not None and str(place).isdigit() else (
        next(i for i, scene in enumerate(places) if scene.get("name") == place) if place is not None else 0)
    scene = places[index]
    path = Path(scene["ply"])
    run_tool(project, "plystats", path)
    points, rgb = _points(path)
    fit_options = dict(upside_down=upside_down, metric=size == "as captured", ceiling_height_m=ceiling_height_m)
    rotation, floor, ceiling, a, n, lo, hi, rule = _fit(points, up_axis, **fit_options)
    captured = _captured(points, rotation)
    if captured is not None:
        # Fit again on the place itself, about the vertical axis the whole scan settled on.
        vertical = "xyz"[int(np.argmax(abs(rotation.inv().apply([0., 1., 0.]))))]
        points, rgb = points[captured], rgb[captured]
        rotation, floor, ceiling, a, n, lo, hi, rule = _fit(points, up_axis or vertical, **fit_options)
    if size == "as captured":
        scale = 1.0
    elif longest_wall_m is not None:
        scale = longest_wall_m / max(hi-lo)
    else:
        scale = (ceiling_height_m or 2.6) / (ceiling-floor)
    dims = np.array([*(hi-lo), ceiling-floor])*scale
    if np.min(dims) < .3 or np.max(dims) > 150:
        raise ValueError("Room bounds are outside 0.3–150 m. Check the measurement and crop the scan to the room.")
    center = ((hi[0]+lo[0])*a + (hi[1]+lo[1])*n)*scale/2
    world = rotation.apply(points)*scale
    uvh = np.column_stack([(world[:,[0,2]]-center) @ a, (world[:,[0,2]]-center) @ n, world[:,1]-floor*scale])
    scene.update(scale=float(scale), flipX=False, rot=rotation.as_euler("XYZ").tolist(), floor=float(floor*scale),
                 room=dict(C=center.tolist(), A=a.tolist(), N=n.tolist(), note="U along the long wall, V across the room."))
    scene.pop("TODO",None)
    config.write_json(project/"src/scene.json", cfg)
    half = dims[:2]/2
    corners = np.array([center+u*a+v*n for u in [-half[0],half[0]] for v in [-half[1],half[1]]])
    low, high = corners.min(axis=0)-.25, corners.max(axis=0)+.25
    def arg(*coords):
        return ",".join(f"{x:.6f}" for x in coords)
    run_tool(project,"plan",arg(low[0],high[0],low[1],high[1]),place=place)
    fitted = json.loads(run_tool(project,"floorfit","--json",place=place))
    suffix = f"_{index}" if index else ""
    with np.load(project/f"tools/out/clearance{suffix}.npz") as cl:
        candidates = _objects(uvh,rgb,a,n,center,dims,cl)
        coverage = _floor_coverage(cl, center, a, n, half)
    seeds = []
    for axis in (0,1):
        for side in (-1,1):
            fixed = side*half[axis]
            extent = half[1-axis]
            seeds.append(arg(fixed,-extent,fixed,extent) if axis == 0 else arg(-extent,fixed,extent,fixed))
            slab = json.loads(run_tool(project,"slab","UV"[axis],arg(fixed-.12,fixed+.12),
                                       arg(-extent,extent),".10","--json",place=place))
            candidates.extend(_wall_candidates(uvh,rgb,dims,axis,side,slab["counts"],slab["edges"]))
    walls = json.loads(run_tool(project,"walls",arg(.15,min(2.15,dims[2]-.1)),*seeds,"--json",place=place))
    checks = [check("orientation", "PASS", rule)]
    if rule == AMBIGUOUS_ORIENTATION:
        fix = ("Ask the user whether the second capture is upside down. If it is, call add_doorway again "
               "with the same portal and to_upside_down true." if index else
               "Look at the survey views. If they are upside down, call survey_scan again with the same size and upside_down true.")
        checks.append(check("orientation-ambiguous", "WARN", "The capture's positive axis was kept.", fix=fix))
    if coverage < .10:
        axis, inverted = ("to_up_axis", "to_upside_down") if index else ("up_axis", "upside_down")
        checks.append(check("floor-support", "WARN", f"{coverage:.1%} of walkable cells have floor splats",
                            "10%", "[floor]", f"Check the floor in the capture. For sideways views choose {axis}. "
                            f"Set {inverted} to true for an inverted capture or false to keep an upright capture upright. "
                            "Crop exterior voids or use a scan with more floor coverage."))
    if ceiling_height_m is None and longest_wall_m is None and size != "as captured":
        fix = ("Compare the reported dimensions with the second place. Its scale uses the chosen 2.6 m ceiling." if index else
               "Ask for one measured dimension or confirm the scan is in metres and call survey_scan with size 'as captured'.")
        checks.append(check("scale-assumed", "WARN", 2.6, tag="[scale]", fix=fix))
    candidates.sort(key=lambda c: (c["kind"], -c["width_m"], c["u"], c["v"]))
    # A large place yields dozens of candidates. Each costs about 20 s to render and one model step to
    # look at, so keep the widest few of each kind.
    kept = {}
    for candidate in candidates:
        kept.setdefault(candidate["kind"], []).append(candidate)
    candidates = [c for group in kept.values() for c in group[:PER_KIND]]
    for i, candidate in enumerate(candidates, 1):
        candidate["id"] = f"c{i}"
    data = dict(room=dict(length_m=round(float(dims[0]),2),width_m=round(float(dims[1]),2),
                          height_m=round(float(dims[2]),2),floor_slope_deg=fitted["slope_deg"], walls=walls),
                candidates=candidates,checks=checks)
    for candidate in candidates:
        candidate["stand_uv"] = standoff(project,candidate,data["room"],place=index)
    extent = [-half[0]-.25,half[0]+.25,-half[1]-.25,half[1]+.25]
    image = project / f"out/survey_plan{suffix}.png"
    run_tool(project, "roomplan",image,"-",arg(*extent),place=place)
    with Image.open(image) as im:
        plan = im.convert("RGB")
    draw = ImageDraw.Draw(plan)
    labels = []
    for c in candidates:
        x,y = ((c["u"]-extent[0])*75, (c["v"]-extent[2])*75)
        for dx,dy in [(7,-9),(-24,-9),(7,4),(-24,4),(14,-23),(-27,15),(0,-34)]:
            tx = max(2,min(plan.width-22,x+dx))
            ty = max(2,min(plan.height-16,y+dy))
            if all(abs(tx-old_x)>19 or abs(ty-old_y)>13 for old_x,old_y in labels):
                break
        labels.append((tx,ty))
        draw.line((x,y,tx+6,ty+6),fill="yellow")
        draw.ellipse([x-4,y-4,x+4,y+4],fill="yellow")
        draw.text((tx,ty),c["id"], fill="white",stroke_width=2,stroke_fill="black")
    plan.save(image)
    config.write_json(project / f"perplexity_survey{suffix}.json", data)
    if not index:
        workspace.set_state(project,survey=True,walk_plan=False,walk_checks=False,preview=False,master=False)
    return data


def render_stills(project):
    """Render each candidate in opening framing; restore the authored walk on every exit."""
    data = json.loads((project/"perplexity_survey.json").read_text(encoding="utf-8"))
    cfg = config.load()
    engine = workspace.state(project)["engine"]
    blocking = project/"src/blocking.ts"
    template = (Path(cfg["repo"])/"core/src/blocking.ts").read_text(encoding="utf-8")
    previous = blocking.read_bytes()
    track = project/"tools/out/track.json"
    old_track = track.read_bytes() if track.is_file() else None
    try:
        for c in data["candidates"]:
            u,v = c["stand_uv"]
            source = re.sub(r"ahead: at\([^\n]+", f'ahead: at({c["u"]}, {c["v"]}, {c["y"]}),', template, count=1)
            source = re.sub(r"export const PATH: WP\[\] = \[.*?\n\];",
                            f"export const PATH: WP[] = [{{u:{u},v:{v},dwell:2}},{{u:{u+.001},v:{v},dwell:2}}];",
                            source,count=1,flags=re.S)
            blocking.write_text(source,encoding="utf-8")
            with tempfile.TemporaryDirectory(dir=project/"out") as tmp:
                folder = Path(tmp)
                if engine == "remotion":
                    output = folder/"frame.png"
                    cmd = proc.python_cmd("tools/prio.py","--",cfg["npx"],"remotion","still","Walkthrough",
                                          output,"--frame=0","--scale=0.5","--props=tools/props_noaudio.json")
                else:
                    script = "hf_render" if engine == "hyperframes" else "pc_render"
                    cmd = proc.python_cmd(f"tools/{script}.py","--out",folder,"--width","960","--frames","0-0","--png")
                rendered = proc.run(cmd,project,600)
                if rendered.code:
                    raise ValueError(f"Candidate {c['id']} still failed: {rendered.out[-500:]}")
                frame, = folder.glob("*.png")
                with Image.open(frame) as image:
                    image.convert("RGB").save(project/f"out/survey_{c['id']}.jpg",quality=90)
    finally:
        blocking.write_bytes(previous)
        if old_track is not None:
            track.write_bytes(old_track)
        else:
            track.unlink(missing_ok=True)
    return dict(summary=f"Rendered {len(data['candidates'])} candidate views.",
                next="Call look for the plan and the candidates.")


def stills(project):
    from .background import start_action
    return start_action("render_survey_stills",project,render_stills)
