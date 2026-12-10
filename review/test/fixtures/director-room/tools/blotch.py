"""Locate a hazy white patch ("blotch") in 3D: project the splats into a frame of a master, mask the bright,
desaturated pixels inside a search box, and print the depth profile of the splats that land in the mask
(count, opacity, color, share of whitish splats per depth bin), to tell a baked highlight on the surface from
splats floating in front of it or sitting behind it.
usage: python -I tools/blotch.py <frame> <x0,y0,x1,y1 search box in 960x540> [master.mp4]
       (default: the newest out/<project>_master_v<N>.mp4; pass the master you are fixing explicitly)"""
import glob, json, os, subprocess, sys
import numpy as np

sys.path.insert(0, __import__('os').path.dirname(__import__('os').path.abspath(__file__)))
import scene

def frame_size():
    """Half-resolution working size matching the project's shape (960x540 for 16:9, 540x960 for 9:16)."""
    if os.path.exists('tools/out/timeline.json'):
        sz = json.load(open('tools/out/timeline.json')).get('size')
        if sz:
            return int(sz[0]) // 2, int(sz[1]) // 2
    return 960, 540


W, H = frame_size()


def latest_master():
    name = os.path.basename(scene.ROOT)
    files = glob.glob(os.path.join(scene.ROOT, 'out', f'{name}_master_v*.mp4'))
    if not files:
        sys.exit(f'no out/{name}_master_v<N>.mp4: pass the master as the last argument')
    return max(files, key=os.path.getmtime)


def frame_rgb(path, n):
    raw = subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', path, '-vf', f'select=eq(n\\,{n}),scale={W}:{H}',
                          '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], capture_output=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(H, W, 3).astype(np.float32) / 255


def camera(n):
    tl = json.load(open('tools/out/timeline.json'))
    p = tl['perFrame'][n]
    o = np.array([p['x'], p['y'], p['z']])
    yaw, pit = p['yaw'], p['pitch']
    f = np.array([np.cos(yaw) * np.cos(pit), np.sin(pit), np.sin(yaw) * np.cos(pit)])
    r = np.cross(f, [0, 1, 0]); r /= np.linalg.norm(r)
    u = np.cross(r, f)
    return o, f, r, u, tl.get('hfov', 64.0)  # the film's lens (src/blocking.ts LENS_HFOV)


def whitish(c):
    mx, mn = c.max(-1), c.min(-1)
    sat = (mx - mn) / np.maximum(mx, 1e-3)
    return (sat < 0.3) & (mx > 0.4)


def project(w, n):
    o, f, r, u, hfov = camera(n)
    xyz = np.stack([w['x'], w['h'], w['z']], 1) - o
    d = xyz @ f
    keep = (d > 0.15) & (d < 8)
    tx = np.tan(np.radians(hfov / 2)); ty = tx * H / W
    px = ((xyz[keep] @ r) / d[keep] / tx + 1) / 2 * W
    py = (1 - (xyz[keep] @ u) / d[keep] / ty) / 2 * H
    return keep, d[keep], px, py


if __name__ == '__main__':
    n = int(sys.argv[1]); x0, y0, x1, y1 = map(int, sys.argv[2].split(','))
    master = sys.argv[3] if len(sys.argv) > 3 else latest_master()
    img = frame_rgb(master, n)
    box = np.zeros((H, W), bool); box[y0:y1, x0:x1] = True
    mask = box & whitish(img)
    ys, xs = np.nonzero(mask)
    print(f'frame {n}: {mask.sum()} whitish px in box, bbox x {xs.min()}-{xs.max()} y {ys.min()}-{ys.max()}')
    w = scene.world(min_op=0.05)
    keep, d, px, py = project(w, n)
    ix, iy = px.astype(int), py.astype(int)
    ok = (ix >= 0) & (ix < W) & (iy >= 0) & (iy < H)
    inm = np.zeros(len(d), bool); inm[ok] = mask[iy[ok], ix[ok]]
    # ring around the mask (same box, non-white pixels) = the surrounding surface
    ring = np.zeros(len(d), bool); ring[ok] = (box & ~mask)[iy[ok], ix[ok]]
    col = w['col'][keep]; op = w['op'][keep]; sm = w['smax'][keep]
    wh = whitish(col)
    for name, sel in (('in patch', inm), ('around it', ring)):
        dd = d[sel]
        print(f'\n{name}: {sel.sum()} splats; opacity-weighted depth median {np.median(dd):.2f} m')
        bins = np.arange(np.floor(dd.min() * 20) / 20, dd.max() + 0.05, 0.05)
        hist = np.digitize(dd, bins)
        print(' depth m   n     op   rgb               whitish  size cm')
        for b in np.unique(hist):
            s = hist == b
            if s.sum() < max(20, sel.sum() // 200):
                continue
            c = col[sel][s].mean(0)
            print(f' {bins[b - 1]:5.2f}  {s.sum():6d}  {op[sel][s].mean():.2f}  '
                  f'{c[0]:.2f} {c[1]:.2f} {c[2]:.2f}    {wh[sel][s].mean():5.0%}   {100 * np.median(sm[sel][s]):.1f}')
