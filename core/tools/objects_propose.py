"""Sparse proposal search, support for architectural planes and shape warnings."""
import numpy as np

VOXEL = .04  # Room-space side of a filled cell in meters.
SIZE = (.15, 6.)  # Range of longest dimensions to propose in meters.
RADIUS = 15  # Search distance in meters around Survey cameras.
CHUNK = 500_000  # Bound temporary arrays during capture transforms and neighbor joins.
JOIN_COLOR = .18  # Maximum Euclidean distance between neighboring cell colors.
PLANE_MIN = 3.0  # Require a broad horizontal span beyond typical freestanding faces.
TILE = .20  # Area samples for plane support, in meters.
TILE_COUNT = 6  # Minimum opaque samples in a supported tile.
TILE_OPACITY = .4  # Only substantial samples can establish a plane.
MIN_OPACITY = .2  # Ignore faint haze before grouping or building the sparse graph.
MIN_CELLS = 12  # Suppress tiny connected islands before measuring them.
MAX_PROPOSALS = 128  # Rank by filled cells before palette, shape and view measurements.


def tile_keys(x, y):
    # Pack two signed tile coordinates into a single key without a dense floor map.
    return (np.floor(x/TILE).astype(np.int64) << 32) | (np.floor(y/TILE).astype(np.int64) & 0xffffffff)


def search_area(cloud, bounds, eyes):
    p = cloud.points
    stats = dict(faint=0, tiny=0, large=0, capped=0)
    planes = []
    cloud.support = []
    idx = np.flatnonzero(cloud.raw["op"] >= MIN_OPACITY)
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
        u0, u1, v0, v1 = map(float, bounds.split(","))
        if not (u0 < u1 and v0 < v1):
            raise ValueError("expected --box u0,u1,v0,v1")
        u, v = p[idx, :2].T
        keep = (u >= u0-PLANE_MIN) & (u <= u1+PLANE_MIN) & (v >= v0-PLANE_MIN) & (v <= v1+PLANE_MIN)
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
        floor = near[np.isin(keys, tiles[counts >= TILE_COUNT], kind="sort")]
        if len(floor):
            keep[floor] = False
            cloud.support.append(tiles[counts >= TILE_COUNT])
            planes.append(dict(kind="floor", axis="h", level=0., removed=len(floor)))
    idx = idx[keep]
    del u, v, h, keep, above, near
    for axis in (2, 0, 1):
        idx = remove_planes(cloud, idx, axis, planes)
    if bounds:
        u, v = p[idx, :2].T
        keep = (u >= u0) & (u <= u1) & (v >= v0) & (v <= v1)
        stats["outside"] += int(len(idx) - keep.sum())
        idx = idx[keep]
    return idx, planes, stats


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
        dense = tiles[samples >= TILE_COUNT]
        if not len(dense):
            continue
        dx = np.ptp(dense >> 32)*TILE
        dy = np.ptp((dense & 0xffffffff).astype(np.int32))*TILE
        if axis == 2:
            dx, dy = max(dx, dy), min(dx, dy)
        if dx < PLANE_MIN or dy < 1.8 or len(dense)*TILE**2 < .45*dx*dy:
            continue
        near = np.flatnonzero(keep & (abs(depth-level) <= 2*VOXEL + 1e-6))
        points = p[idx[near]]
        removed = near[np.isin(tile_keys(points[:, a], points[:, b]), dense, kind="sort")]
        keep[removed] = False
        cloud.support.append(dense)
        planes.append(dict(kind="ceiling" if axis == 2 else "wall", axis="uvh"[axis],
                           level=float(level), removed=len(removed)))
    return idx[keep]


def groups(cloud, idx, stats):
    """Padded integer keys give all 26 neighbors without allocating the space between cells."""
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    # Quantize grouping coordinates to micrometers before binning. Float32 capture
    # roundoff at exact cell boundaries must not open gaps in a regular sample lattice.
    cells = np.floor(cloud.points[idx].round(6) / VOXEL + .50000001).astype(np.int64)
    cells -= cells.min(0)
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
    span = (hi-lo+1)*VOXEL
    big = (span[:, 2] >= SIZE[0]) | (np.hypot(span[:, 0], span[:, 1]) >= SIZE[0])
    weights = np.bincount(labels)
    big &= weights >= MIN_CELLS
    stats["tiny"] = int(n - big.sum())
    # Sparse keys are position sorted. Stable ties resolve by the first occupied cell.
    ranked = np.flatnonzero(big)
    ranked = ranked[np.argsort(-weights[ranked], kind="stable")]
    # Very large groups must not take the places of smaller, valid candidates.
    huge = (span[:, 2] > SIZE[1]+2*VOXEL) | (span[:, :2].max(1) > SIZE[1]*np.sqrt(2)+2*VOXEL)
    stats["large"] = int(huge[ranked].sum())
    ranked = ranked[~huge[ranked]]
    stats["capped"] = max(0, len(ranked) - MAX_PROPOSALS)
    ranked = ranked[:MAX_PROPOSALS]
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
        u0, u1, v0, v1 = map(float, bounds.split(","))
        edge = min(low[0]-u0, u1-high[0], low[1]-v0, v1-high[1]) <= VOXEL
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
        axis = "uvh".index(plane["axis"])
        a, b = [i for i in range(3) if i != axis]
        floor = plane["kind"] == "floor"
        if floor:
            distance = p[:, 2] - cloud.ground(*p[:, :2].T)
        else:
            distance = abs(p[:, axis] - plane["level"])
        # Estimate lost depth only where an exposed end abuts a supported removal band.
        near = np.flatnonzero(distance <= (2 if floor else 3)*VOXEL + 1e-6)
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
