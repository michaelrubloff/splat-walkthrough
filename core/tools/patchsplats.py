"""Which splats make a white patch? Front-to-back blend weights (opacity x transmittance in front) at the patch
pixels of one frame; prints where the main white contributors sit (room U/V/h) and, if tools/out/reflection_scan.npz
exists, how far behind the surface reflections.py found them over the whole path.
Saves tools/out/patches/patch_<frame>_<x0>.npz; reflections.py rebuilds the clean PLY from every file there.
usage: python -I tools/patchsplats.py <frame> <x0,y0,x1,y1 box in 960x540> [master.mp4]
       (default: the newest out/<project>_master_v<N>.mp4; pass the master you are fixing explicitly)"""
import os, sys
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene, blotch, reflections as R

n = int(sys.argv[1]); x0, y0, x1, y1 = map(int, sys.argv[2].split(','))
W, H = blotch.W, blotch.H
img = blotch.frame_rgb(sys.argv[3] if len(sys.argv) > 3 else blotch.latest_master(), n)
box = np.zeros((H, W), bool); box[y0:y1, x0:x1] = True
mask = box & blotch.whitish(img)
w = scene.world(min_op=0.05)
U, V = scene.to_uv(w['x'], w['z'])
keep, d, px, py = blotch.project(w, n)
idx = np.nonzero(keep)[0]
pix = np.floor(py).astype(np.int64) * W + np.floor(px).astype(np.int64)
ok = (px >= 0) & (px < W) & (py >= 0) & (py < H)
# Half-res points are sparse; blend over 3x3 px cells so every cell has a full stack of splats
cell = (np.floor(py / 3).astype(np.int64) * ((W + 2) // 3) + np.floor(px / 3).astype(np.int64))
inpatch = np.zeros(len(idx), bool); inpatch[ok] = mask.reshape(-1)[pix[ok]]
cells = np.unique(cell[inpatch])
sel = np.isin(cell, cells) & ok
ci, de, ii = cell[sel], d[sel], idx[sel]
o = np.lexsort((de, ci)); ci, de, ii = ci[o], de[o], ii[o]
op = w['op'][ii]
logt = np.log1p(-np.clip(op, 0, 0.999)); cum = np.cumsum(logt)
start = np.searchsorted(ci, ci)                         # first element of each element's cell
before = np.concatenate([[0.0], cum])[start]
T = np.exp(cum - logt - before)                         # transmittance in front of each splat
wt = op * T
wh = R.whitish(w['col'][ii])
tot = np.bincount(np.searchsorted(cells, ci), weights=wt, minlength=len(cells))
print(f'frame {n}: {mask.sum()} patch px, {len(cells)} cells; mean coverage {tot.mean():.2f}; '
      f'white share of the blend {wt[wh].sum() / wt.sum():.0%}')
c = wh & (wt > 0.01)
print(f'white contributors (weight > 0.01): {c.sum()} splats, {wt[c].sum() / wt.sum():.0%} of the patch blend')
uu, vv, hh = U[ii[c]], V[ii[c]], w['h'][ii[c]]
# depth bins across V: they assume the surface runs along V = 0 of the room frame (set room.C on it to use them)
for lo, hi in ((-9, -0.08), (-0.08, 0.1), (0.1, 0.3), (0.3, 0.7)):
    s = (vv >= lo) & (vv < hi)
    if s.any():
        print(f'  V {lo:+.2f}..{hi:+.2f}: {s.sum():5d} splats, {wt[c][s].sum() / wt.sum():5.1%} of blend, '
              f'U {np.percentile(uu[s], 5):.2f}..{np.percentile(uu[s], 95):.2f}, h {hh[s].min():.2f}..{hh[s].max():.2f}')
if os.path.exists('tools/out/reflection_scan.npz'):
    z = np.load('tools/out/reflection_scan.npz')
    pos = np.searchsorted(z['cand'], ii[c])
    found = (pos < len(z['cand'])) & (z['cand'][np.minimum(pos, len(z['cand']) - 1)] == ii[c])
    mb = z['minb'][pos[found]]
    print(f'  in scan: {found.sum()}; min-behind over the path: ' +
          ' '.join(f'p{q}={np.percentile(mb, q):+.2f}' for q in (10, 25, 50, 75, 90)))
    for th in (0.10, 0.06, 0.03, 0.0):
        print(f'    removed at threshold {th:.2f}: {(mb > th).mean():.0%} of contributors, '
              f'{wt[c][found][mb > th].sum() / wt.sum():.0%} of the patch blend')
nw = ~wh
surf = (wt[nw, None] * w['col'][ii[nw]]).sum(0) / wt[nw].sum()     # what the surface itself contributes here
print('  surface color (non-white blend mean):', np.round(surf, 3), ' white mean:', np.round(w['col'][ii[c]].mean(0), 3))
os.makedirs('tools/out/patches', exist_ok=True)
np.savez(f'tools/out/patches/patch_{n}_{x0}.npz', idx=ii[c], surface=surf)
