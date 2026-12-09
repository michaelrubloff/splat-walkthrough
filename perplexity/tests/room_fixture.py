"""Write an indoor Gaussian scan from surveyed surfaces with known dimensions."""
import numpy as np


def write_room(path, density=1, stray_splats=False, upside_down=False, duct_samples=0, two_floors=False):
    rng = np.random.default_rng(721)
    points, colors = [], []

    def face(count, lo, hi, color, door=False, art=False):
        p = rng.uniform(lo, hi, size=(count * density, 3))
        if door:
            p = p[~((abs(p[:, 2]) < .45) & (p[:, 1] < 2.05))]
        rgb = np.tile(color, (len(p), 1))
        if art:
            rgb[(abs(p[:, 2]) < .60) & (abs(p[:, 1] - 1.5) < .40)] = [0.05, 0.13, .94]
        points.append(p)
        colors.append(rgb)

    face(11000 if upside_down else 3700, [-3,0,-2], [3,0,2], [.4, .4, .4])
    # In the station variant the upper boundary is another concrete deck above the lower floor.
    face(6500 if two_floors else 3700, [-3,2.6,-2], [3,2.6,2], [.4]*3 if two_floors else [.92]*3)
    for z in [-2, 2]:
        face(2200, [-3,0,z], [3,2.6,z], [.92, .92, .92])
    for x in [-3,3]:
        face(1950, [x,0,-2], [x,2.6,2], [.92, .92, .92], door=x<0, art=x>0)
    lo, hi = np.array([-.8,0,-.5]), np.array([.2,1,.5])
    for axis in range(3):
        for v in (lo[axis], hi[axis]):
            low, high = lo.copy(), hi.copy()
            low[axis] = high[axis] = v
            face(700, low, high, [.9, .08, .08])
    if stray_splats:
        for x, z in [(-14.7, -4.55), (14.7, 4.55)]:
            face(3, [x, .9, z], [x + .01, 1.1, z + .01], [.7, .7, .7])
    if upside_down:
        face(320, [-3, -1.5, -2], [3, -.3, 2], [.6, .6, .6])
    if duct_samples or two_floors:
        # Ducts or deck beams provide interior evidence just below the upper plane.
        for z in (-1.4, -.9, .9, 1.4):
            face(duct_samples or 700, [-2.5, 1.9, z], [2.5, 2.3, z], [.6, .6, .6])
    if not (upside_down or duct_samples or two_floors):
        # In an ordinary furnished room the lower plane has about 1.5x the upper plane's support.
        face(1100, [-3,0,-2], [3,0,2], [.4, .4, .4])
    p = np.concatenate(points) + rng.normal(scale=.001, size=(sum(map(len, points)),3))
    a = np.deg2rad(3)
    xyz = .5 * (p @ [[1,0,0],[0,np.cos(a),np.sin(a)],[0,-np.sin(a),np.cos(a)]])
    if upside_down:
        xyz[:, 1:] *= -1
    f = "x y z f_dc_0 f_dc_1 f_dc_2 opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3".split()
    data = np.zeros((len(p), len(f)), dtype="<f4")
    data[:, :3] = xyz
    data[:, 3:6] = (np.concatenate(colors) - .5) / .2820948
    data[:, 6], data[:, 7:10], data[:, 10] = 4., -4.4, 1.
    with path.open("xb") as out:
        out.write(("\n".join(["ply", "format binary_little_endian 1.0", f"element vertex {len(p)}",
                              *(f"property float {k}" for k in f), "end_header", ""])).encode("ascii"))
        out.write(data.tobytes())
    return path
