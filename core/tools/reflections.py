"""Neutralise the "reflection" splats that make hazy white patches on a glossy surface, and write a cleaned PLY
([reflections]; the procedure is in the skill's diagnose.md, "Baked reflections").

Splat training models a reflection in a glossy finish partly as a virtual image *behind* the surface and partly as
whitish splats on it. Through a thin, semi-transparent surface layer that reads as a hazy white patch.

Selection is data-driven, so nothing outside those patches changes: tools/patchsplats.py takes the white splats that
actually blend into each patch (front-to-back blend weight > 0.01) over several frames of each shot and saves them
in tools/out/patches/. Each is recoloured to the surface colour those same pixels get from their non-white splats
(the median over the views), with its view-dependent SH zeroed. Opacity, position and shape are untouched:
recolouring keeps the surface's coverage, where deleting let black through and left a grey haze.
whitish() here and blotch.whitish() were tuned on white highlights over a dark green finish: adjust both to the
colour of the blotch you see (a firelight reflection on wood may be orange).

Tried first and dropped: (1) visibility along the camera path with point-projected splats (these surfaces only reach
~0.4-0.6 coverage as points, so nothing ever registered as opaque); (2) geometric zones behind the wall plane with
neighbour colours (the neighbours there were reflections too, so the patch took their colour).
usage: python -I tools/reflections.py [--write]   (with --write: <scene.json ply>_clean.ply next to the original)"""
import glob, os, shutil, sys
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene

SH_C0 = 0.28209479177387814
OUT = os.path.splitext(scene.CFG['ply'])[0] + '_clean.ply'  # next to the original, which is never modified


def whitish(c):
    mx, mn = c.max(-1), c.min(-1)
    return ((mx - mn) / np.maximum(mx, 1e-3) < 0.3) & (mx > 0.55)


def main(write):
    off, props, n = scene.read_ply_header(scene.CFG['ply'])
    d = np.memmap(scene.CFG['ply'], dtype=np.float32, mode='r', offset=off, shape=(n, len(props)))
    P = {p: i for i, p in enumerate(props)}
    rows = np.nonzero(1 / (1 + np.exp(-np.array(d[:, P['opacity']]))) > 0.05)[0]   # scene.raw()'s rows
    files = sorted(glob.glob('tools/out/patches/patch_*.npz'))
    idx = np.unique(np.concatenate([np.load(f)['idx'] for f in files]))
    surfs = np.array([np.load(f)['surface'] for f in files])
    # one surface colour: median over the views (a view whose box caught a neighbouring highlight is out-voted)
    surf = np.median(surfs, 0)
    print(f'{len(files)} patch views -> {len(idx)} splats to recolour; surface {np.round(surf, 3)} '
          f'(views: {", ".join(str(np.round(x, 2)) for x in surfs)})')
    r = rows[idx]
    if write:
        print('writing', OUT)
        shutil.copyfile(scene.CFG['ply'], OUT)
        m = np.memmap(OUT, dtype=np.float32, mode='r+', offset=off, shape=(n, len(props)))
        for c in range(3):
            m[r, P[f'f_dc_{c}']] = np.float32((surf[c] - 0.5) / SH_C0)
        for p in props:
            if p.startswith('f_rest_'):
                m[r, P[p]] = 0.0
        m.flush()
        np.save('tools/out/reflection_rows.npy', r)
        print('done')


if __name__ == '__main__':
    main('--write' in sys.argv)
