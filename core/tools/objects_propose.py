"""Sparse proposal search, support for architectural planes and shape warnings."""
import numpy as np

VOXEL = .04  # Room-space side of a filled cell in meters.
SIZE = (.15, 6.)  # Range of longest dimensions to propose in meters.
POST_HEIGHT = 12.  # Allow signals above the usual object limit on narrow uprights.
POST_WIDTH = 1.5  # Maximum footprint span for a tall post in meters.
RADIUS = 15  # Search distance in meters around Survey cameras.
CHUNK = 500_000  # Bound temporary arrays during capture transforms and neighbor joins.
JOIN_COLOR = .25  # Maximum Euclidean distance between neighboring cell colors.
PLANE_MIN = 3.0  # Require a broad horizontal span beyond typical freestanding faces.
TILE = .20  # Area samples for plane support, in meters.
TILE_COUNT = 6  # Minimum opaque samples in a supported tile.
TILE_OPACITY = .4  # Only substantial samples can establish a plane.
MIN_OPACITY = .2  # Ignore faint haze before grouping or building the sparse graph.
MIN_CELLS = 12  # Suppress tiny connected islands before measuring them.
MAX_PROPOSALS = 128  # Rank by filled cells before palette, shape and view measurements.
MIN_SAMPLE = 30000  # Require enough opaque points to estimate surface density.
MIN_SPAN = 9.  # Small captures lack room-scale statistics, use the original defaults.


def settings(cloud):
    """Estimate sampling from occupied 20 cm cubes, independent of the requested crop."""
    defaults = dict(opacity=MIN_OPACITY, minCells=MIN_CELLS, tileCount=TILE_COUNT,
                    planeSpan=PLANE_MIN, cell=VOXEL, cap=MAX_PROPOSALS)
    op = cloud.raw["op"]
    solid = np.flatnonzero(op >= TILE_OPACITY)
    if len(solid) < MIN_SAMPLE:
        return defaults
    width = max(float(np.ptp(np.percentile(cloud.points[solid, i], [5, 95]))) for i in (0, 1))
    if width < MIN_SPAN:
        return defaults
    radius = float(np.median(cloud.raw["smax"][solid])) * cloud.scale
    if not np.isfinite(radius) or radius <= 0:
        return defaults
    # Weight by samples so isolated outliers do not dominate open street captures.
    key = np.zeros(len(solid), np.int64)
    for axis in range(3):
        x = np.floor(cloud.points[solid, axis]/TILE)
        key = (key << 21) | (x.clip(-1048576, 1048575).astype(np.int64) & 0x1fffff)
    counts = np.unique(key, return_counts=True)[1]
    density = int(np.searchsorted(np.cumsum(np.bincount(counts, weights=counts)), len(solid)/2))
    spacing = TILE / np.sqrt(density)
    # Limit departures from four centimeters. Larger cells can bridge an entire thin sign.
    cell = round(float(np.clip(.03 + .25*spacing + .1*radius, .038, .044)), 3)
    # Sparse facades break into short patches even on a very long street.
    span = min(2.4 + .025*width, 2.6 + .06*np.sqrt(density))
    return dict(opacity=round(float(np.clip(.4 - .3*np.median(op), .1, .25)), 2),
                minCells=int(np.clip(round(.25*density), 8, 40)),
                tileCount=int(np.clip(round(np.sqrt(density)), 3, 10)),
                planeSpan=round(float(np.clip(span, 2.6, 4.)), 1),
                cell=cell, cap=int(np.clip(round(8*width), 96, 384)),
                samplesPerTile=density, medianRadius=round(radius, 5), span=round(width, 2))


def tile_keys(x, y):
    # Pack two signed tile coordinates into a single key without a dense floor map.
    return (np.floor(x/TILE + .5).astype(np.int64) << 32) | (np.floor(y/TILE + .5).astype(np.int64) & 0xffffffff)


def limits_for(bounds):
    values = np.asarray(bounds.split(","), float)
    if len(values) not in (4, 6) or not np.isfinite(values).all() or not np.all(values[::2] < values[1::2]):
        raise ValueError("expected --box u0,u1,v0,v1[,h0,h1]")
    return values[::2], values[1::2]


def search_area(cloud, bounds, eyes):
    p = cloud.points
    stats = dict(faint=0, tiny=0, large=0, capped=0)
    planes = []
    cloud.support = []
    cfg = cloud.settings = settings(cloud)
    idx = np.flatnonzero(cloud.raw["op"] >= cfg["opacity"])
    if len(idx):
        # Faint outliers beyond an open end must not conceal the capture boundary.
        limits = np.array([[np.inf]*3, [-np.inf]*3])
        for i in range(0, len(idx), CHUNK):
            part = p[idx[i:i+CHUNK]]
            limits[0] = np.minimum(limits[0], part.min(0))
            limits[1] = np.maximum(limits[1], part.max(0))
        cloud.limits = limits
    stats["faint"] = len(p) - len(idx)
    if bounds:
        lo, hi = limits_for(bounds)
        keep = np.ones(len(idx), bool)
        for axis in range(2):
            x = p[idx, axis]
            keep &= (x >= lo[axis]-PLANE_MIN) & (x <= hi[axis]+PLANE_MIN)
    else:
        from scipy.spatial import cKDTree
        if not eyes:
            raise ValueError("no Survey cameras here, use --box u0,u1,v0,v1")
        tree = cKDTree(eyes)
        keep = np.empty(len(idx), bool)
        for i in range(0, len(idx), CHUNK):
            keep[i:i+CHUNK] = tree.query(p[idx[i:i+CHUNK]], distance_upper_bound=RADIUS)[0] < RADIUS
    stats["outside"] = int(len(idx) - keep.sum())
    idx = idx[keep]
    u, v, h = p[idx].T
    above = h - cloud.ground(u, v)
    near = np.flatnonzero(abs(above) < VOXEL - 1e-6)
    keep = above >= -VOXEL
    stats["below"] = int(len(idx) - keep.sum())
    if len(near):
        keys = tile_keys(u[near], v[near])
        tiles, counts = np.unique(keys[cloud.raw["op"][idx[near]] >= TILE_OPACITY], return_counts=True)
        floor = near[np.isin(keys, tiles[counts >= cfg["tileCount"]], kind="sort")]
        if len(floor):
            keep[floor] = False
            cloud.support.append(tiles[counts >= cfg["tileCount"]])
            planes.append(dict(kind="floor", axis="h", level=0., removed=len(floor)))
    idx = idx[keep]
    del u, v, h, keep, above, near
    for axis in (2, 0, 1):
        idx = remove_planes(cloud, idx, axis, planes)
    idx = local_planes(cloud, idx, planes)
    if bounds:
        keep = np.ones(len(idx), bool)
        for axis in range(len(lo)):
            x = p[idx, axis]
            keep &= (x >= lo[axis]) & (x <= hi[axis])
        stats["outside"] += int(len(idx) - keep.sum())
        idx = idx[keep]
    return idx, planes, stats


def patches(dense, horizontal, span):
    """Score each contiguous footprint independently, even at the same depth."""
    from scipy.spatial import cKDTree
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    xy = np.column_stack([dense >> 32, (dense & 0xffffffff).astype(np.int32)])
    i, j = cKDTree(xy).query_pairs(1, output_type="ndarray").T
    n, labels = connected_components(coo_matrix((np.ones(len(i), bool), (i, j)),
                                               shape=(len(xy),)*2), directed=False)
    low = np.full((n, 2), np.inf)
    high = -low
    np.minimum.at(low, labels, xy)
    np.maximum.at(high, labels, xy)
    dx, dy = ((high-low+1)*TILE).T
    if horizontal:
        dx, dy = np.maximum(dx, dy), np.minimum(dx, dy)
    accept = (dx >= span) & (dy >= 1.8) & (np.bincount(labels)*TILE**2 >= .45*dx*dy)
    return dense[accept[labels]]


def remove_planes(cloud, idx, axis, planes):
    """Count dense opaque tiles, then trim only at supported locations."""
    if not len(idx):
        return idx
    p = cloud.points
    depth = p[idx, axis]
    opaque = cloud.raw["op"][idx] >= TILE_OPACITY
    bins, counts = np.unique(np.rint(depth[opaque] / VOXEL), return_counts=True)
    keep = np.ones(len(idx), bool)
    a, b = [i for i in range(3) if i != axis]
    for j in np.argsort(-counts, kind="stable")[:32]:
        if counts[j] < max(100, 3*np.median(counts) if len(counts) > 3 else 0):
            break
        level = bins[j] * VOXEL
        if axis == 2 and level < 2:
            continue
        band = keep & opaque & (abs(depth-level) <= VOXEL)
        if band.sum() < 100:
            continue
        points = p[idx[band]]
        tiles, samples = np.unique(tile_keys(points[:, a], points[:, b]), return_counts=True)
        dense = tiles[samples >= cloud.settings["tileCount"]]
        if not len(dense):
            continue
        dense = patches(dense, axis == 2, cloud.settings["planeSpan"])
        if not len(dense):
            continue
        near = np.flatnonzero(keep & (abs(depth-level) <= 2*VOXEL + 1e-6))
        points = p[idx[near]]
        hit = np.isin(tile_keys(points[:, a], points[:, b]), dense, kind="sort")
        # Include the last partial row along a supported face, up to one cell beyond its tiles.
        for da, db in ((0, VOXEL), (0, -VOXEL), (VOXEL, 0), (-VOXEL, 0)):
            rim = np.flatnonzero(~hit)
            hit[rim] = np.isin(tile_keys(points[rim, a]+da, points[rim, b]+db), dense, kind="sort")
        removed = near[hit]
        keep[removed] = False
        cloud.support.append(dense)
        planes.append(dict(kind="ceiling" if axis == 2 else "wall", axis="uvh"[axis],
                           level=float(level), removed=len(removed)))
    return idx[keep]


def local_planes(cloud, idx, planes):
    """Fit tangent planes in occupied tiles and connect them across slopes and steps."""
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    from scipy.spatial import cKDTree
    if not len(idx):
        return idx
    cfg = cloud.settings
    opaque = idx[cloud.raw["op"][idx] >= TILE_OPACITY]
    if not len(opaque):
        return idx
    cells = np.floor(cloud.points[opaque]/TILE + .5).astype(np.int64)
    cells -= cells.min(0)
    u, v = (cells.max(0)[:2]+1).tolist()
    _, inv, counts = np.unique(cells @ [1, u, u*v], return_inverse=True, return_counts=True)
    del cells
    dense = np.flatnonzero(counts >= cfg["tileCount"])
    if not len(dense):
        return idx
    inv = inv.ravel()

    def mean(x):
        return np.bincount(inv, weights=x)[dense]/counts[dense]

    # Accumulate second moments one column at a time, never a covariance matrix per point.
    p = cloud.points
    center = np.stack([mean(p[opaque, a]) for a in range(3)], axis=1)
    cov = np.empty((len(dense), 3, 3))
    for a in range(3):
        for b in range(a+1):
            moment = mean(p[opaque, a]*p[opaque, b]) - center[:, a]*center[:, b]
            cov[:, a, b] = cov[:, b, a] = moment.round(10)
    del opaque, inv
    values, vectors = np.linalg.eigh(cov)
    # Reject line-like tiles (rails and poles) and three-dimensional clutter.
    flat = (values[:, 1] > (.1*TILE)**2) & (values[:, 0] < .18*values[:, 1])
    center = center[flat].round(6)
    normal = vectors[flat, :, 0]
    if not len(center):
        return idx
    horizontal = abs(normal[:, 2]) > .68
    i, j = cKDTree(center).query_pairs(1.8*TILE, output_type="ndarray").T
    parallel = abs(np.sum(normal[i]*normal[j], axis=1)) >= .9
    gap = abs(np.sum((center[i]-center[j])*normal[i], axis=1))
    same = parallel & (horizontal[i] == horizontal[j]) & (gap <= np.where(horizontal[i], TILE, 2*VOXEL))
    i, j = i[same], j[same]
    graph = coo_matrix((np.ones(len(i), bool), (i, j)), shape=(len(center),)*2)
    n, label = connected_components(graph, directed=False)
    del graph, i, j, cov, vectors
    low = np.full((n, 3), np.inf)
    high = -low
    np.minimum.at(low, label, center)
    np.maximum.at(high, label, center)
    dx, dy, dz = (high-low+TILE).T
    width = np.hypot(dx, dy)
    # A level ceiling cut can leave long strips of arch on either side of its crown.
    long, short = np.maximum(dx, dy), np.minimum(dx, dy)
    broad = (long >= cfg["planeSpan"]) & (short >= .9) & (long*short >= 1.5*cfg["planeSpan"])
    ground = horizontal & broad[label]
    walls = ~horizontal & (width[label] >= cfg["planeSpan"]) & (dz[label] >= 1.8)
    area = np.where(horizontal, (dx*dy)[label], (width*dz)[label])
    enough = np.bincount(label)[label]*TILE**2 >= .32*area
    active = enough & (ground | walls)
    if not active.any():
        return idx
    # Extend a supported plane into neighboring partial tiles. Only remove
    # points close to that tangent, leaving vertical stems through the surface.
    selected = np.flatnonzero(active)
    tree = cKDTree(center[active])
    kind = np.zeros(len(idx), np.uint8)
    for start in range(0, len(idx), CHUNK):
        pts = p[idx[start:start+CHUNK]]
        dist, nearest = tree.query(pts, distance_upper_bound=1.6*TILE)
        near = np.flatnonzero(np.isfinite(dist))
        tile = selected[nearest[near]]
        depth = abs(np.sum((pts[near]-center[tile])*normal[tile], axis=1))
        hit = depth <= VOXEL
        zone = np.where(horizontal[tile], np.where(center[tile, 2] < 2, 1, 2), 3)
        kind[start+near[hit]] = zone[hit]
    for code, name in enumerate(("ground", "overhead", "wall"), 1):
        removed = idx[kind == code]
        if not len(removed):
            continue
        axis = 2 if code != 3 else int(np.argmax(np.median(abs(normal[active & ~horizontal, :2]), axis=0)))
        planes.append(dict(kind=name, axis="uvh"[axis], level=round(float(np.median(p[removed, axis])), 3),
                           removed=len(removed), local=True))
        cloud.support.append(None if code == 1 else cKDTree(np.unique(np.rint(p[removed]/VOXEL), axis=0)*VOXEL))
    return idx[kind == 0]


def groups(cloud, idx, stats):
    """Padded integer keys give all 26 neighbors without allocating the space between cells."""
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    # Quantize grouping coordinates to micrometers before binning. Float32 capture
    # roundoff at exact cell boundaries must not open gaps in a regular sample lattice.
    cell, cap = cloud.settings["cell"], cloud.settings["cap"]
    cells = np.floor(cloud.points[idx].round(6) / cell + .50000001).astype(np.int64)
    origin = cells.min(0)
    cells -= origin
    nu, nv = (cells[:, :2].max(0) + 3).tolist()
    flat = cells[:, 0] + nu * (cells[:, 1] + nv * cells[:, 2])
    del cells
    keys, inv, count = np.unique(flat, return_inverse=True, return_counts=True)
    inv = inv.reshape(-1)
    rgb = np.column_stack([np.bincount(inv, weights=cloud.raw[c][idx]) / count for c in "rgb"])
    edges = []
    for dz, dy, dx in np.ndindex(3, 3, 3):
        delta = dx-1 + nu * (dy-1 + nv * (dz-1))
        if delta <= 0:
            continue
        for start in range(0, len(keys), CHUNK):
            target = keys[start:start+CHUNK] + delta
            dest = np.searchsorted(keys, target)
            src = np.flatnonzero(keys[dest.clip(max=len(keys)-1)] == target)
            dest = dest[src]
            src += start
            match = np.sum((rgb[src] - rgb[dest])**2, axis=1) <= JOIN_COLOR**2
            edges.append(np.array([src[match], dest[match]], dtype=np.int32))
    i, j = np.concatenate(edges, axis=1)
    del edges, rgb, flat
    graph = coo_matrix((np.ones(len(i), bool), (i, j)), shape=(len(keys),)*2)
    n, labels = connected_components(graph, directed=False)
    del graph, i, j
    # Reject tiny islands before gathering their splats.
    lo = np.full((n, 3), np.inf)
    hi = -lo
    for axis, pos in enumerate((keys % nu, keys // nu % nv, keys // (nu*nv))):
        np.minimum.at(lo[:, axis], labels, pos)
        np.maximum.at(hi[:, axis], labels, pos)
    span = (hi-lo+1)*cell
    big = (span[:, 2] >= SIZE[0]) | (np.hypot(span[:, 0], span[:, 1]) >= SIZE[0])
    weights = np.bincount(labels)
    big &= weights >= cloud.settings["minCells"]
    stats["tiny"] = int(n - big.sum())
    # Sparse keys are position sorted. Stable ties resolve by the first occupied cell.
    ranked = np.flatnonzero(big)
    ranked = ranked[np.argsort(-weights[ranked], kind="stable")]
    # Very large groups must not take the places of smaller, valid candidates.
    huge = (span[:, 2] > SIZE[1]+2*cell) | (span[:, :2].max(1) > SIZE[1]*np.sqrt(2)+2*cell)
    huge &= (span[:, 2] > POST_HEIGHT+2*cell) | (span[:, :2].max(1) > POST_WIDTH+2*cell)
    stats["large"] = int(huge[ranked].sum())
    for g in ranked[huge[ranked]]:
        center = (origin + (lo[g]+hi[g])/2)*cell
        stats.setdefault("oversize", []).append(dict(at=center.round(2).tolist(), size=span[g].round(2).tolist()))
    ranked = ranked[~huge[ranked]]
    stats["capped"] = max(0, len(ranked) - cap)
    ranked = ranked[:cap]
    label = labels[inv]
    order = np.argsort(label, kind="stable")
    offsets = np.r_[0, np.cumsum(np.bincount(label))]
    del hi, lo, span, labels, label, inv, keys, pos
    for group in ranked:
        yield idx[order[offsets[group]:offsets[group+1]]]


def interior_partition(p, e):
    """A dense cross-section well inside the footprint suggests two touching shells."""
    t = np.radians(e["yawDeg"])
    c, s = np.cos(t), np.sin(t)
    local = (p - e["at"]["room"]) @ [[c, -s, 0], [s, c, 0], [0, 0, 1]]
    half = np.array(e["size"])/2
    interior = local[np.all(abs(local) < half - VOXEL, axis=1)]
    for a, b in ((0, 1), (1, 0)):
        if half[a] < .15 or min(half[b], half[2]) < 2*VOXEL:
            continue
        bins, counts = np.unique(np.rint(interior[:, a]/VOXEL), return_counts=True)
        if not len(bins) or counts.max() < max(12, .15*len(interior)):
            continue
        wall = interior[abs(interior[:, a]-bins[counts.argmax()]*VOXEL) <= VOXEL]
        if len(np.unique(tile_keys(wall[:, b], wall[:, 2]))) * TILE**2 > 2*half[b]*half[2]:
            return True
    return False


def warnings(cloud, p, e, planes, bounds, eyes, limits):
    flags, cuts = [], []
    if interior_partition(p, e):
        flags.append("possibly merged")
    low, high = p.min(0), p.max(0)
    if bounds:
        lo, hi = limits_for(bounds)
        edge = bool(np.any(low[:len(lo)]-lo <= VOXEL) or np.any(hi-high[:len(hi)] <= VOXEL))
    else:
        from scipy.spatial import cKDTree
        edge = cKDTree(eyes).query(p)[0].max() >= RADIUS - VOXEL
    # An open side at the observed scan boundary may be a truncation, even without a search box.
    for i in (0, 1):
        for end, limit in zip((low[i], high[i]), limits):
            if abs(end-limit[i]) < VOXEL and high[i]-low[i] > 2*VOXEL:
                face = p[abs(p[:, i]-end) < VOXEL]
                cross = (high[1-i]-low[1-i])*(high[2]-low[2])
                # At a cut only the narrow rim survives. Coarse architectural tiles
                # overestimate its coverage on a small object, so measure in shape cells.
                tiles = np.floor(face[:, [1-i, 2]]/VOXEL)
                edge |= len(np.unique(tiles, axis=0))*VOXEL**2 < .6*cross
    if edge:
        flags.append("scan edge")
    for plane, support in zip(planes, cloud.support):
        if plane.get("local"):
            if support is not None:
                distance = support.query(p, distance_upper_bound=1.6*VOXEL)[0].min()
                if np.isfinite(distance):
                    cuts.append(dict(kind=plane["kind"], meters=round(float(distance), 4), local=True))
            continue
        axis = "uvh".index(plane["axis"])
        a, b = [i for i in range(3) if i != axis]
        if plane["kind"] == "floor" or (axis == 2 and low[2] >= plane["level"]):
            continue  # Ground contact is expected, unlike a cut face at a wall or ceiling.
        distance = abs(p[:, axis] - plane["level"])
        near = np.flatnonzero(distance <= 3*VOXEL + 1e-6)
        if not len(near):
            continue
        keys = tile_keys(p[near, a], p[near, b])
        hits = near[np.isin(keys, support, kind="sort")]
        if len(hits):
            cuts.append(dict(kind=plane["kind"], axis=plane["axis"], level=plane["level"],
                             meters=round(float(distance[hits].min()), 4)))
    if cuts:
        flags.append("clipped")
    e.update(flags=flags, cuts=cuts)
