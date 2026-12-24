"""Add a place (another capture) to the film, or give a place a sky file.

A film can join several captures with portals and walk through them in one take (src/places.ts; the skill's
SKILL.md, "Films of more than one place"). This links the capture into public/ and adds its entry to src/scene.json;
other formats are converted beside the project first. The capture is never written to ([ply-copy]).

usage: python -I tools/addplace.py <name> <capture> [--sky <sky>] [--lod <n>]    a new place
       python -I tools/addplace.py --sky <sky> [--place <name|index>]   a sky for an existing place (default: the first)
  name   letters, digits, - and _: the place's name in scene.json and its file in public/ (<name>.ply)
  --lod  select a level of an LCC or LCC2 capture (0 is finest)
  --sky  an environment capture that goes with the place (a sky dome); drawn with it, same transform. The camera's
         far plane ("far" in scene.json) is raised to reach it.

Then survey the new place like any capture, with --place <name> on the tools: plystats, floorfit (its "scale",
"rot" and "floor"), walls (its "room"), mkviews and the Survey render, floormap or floorplane, plan. Last, write the
portal that leads to it into scene.json "portals" and its clock into src/blocking.ts PORTAL_KEYS.
"""
import argparse
import json
import os
import re
import shutil
import sys
import tempfile
from pathlib import Path

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scanin

ROOT = Path(__file__).absolute().parents[1]
PUBLIC = ROOT / 'public'
SCENE = ROOT / 'src/scene.json'


def engine_store():
    # A copied project has no deps.py. Follow new_scan's provenance to read
    # the original skill's settings as data, without importing code from it.
    if os.environ.get('SPLAT_ENGINES'):
        return Path(os.environ['SPLAT_ENGINES'])
    project = ROOT
    seen = set()
    while project not in seen:
        seen.add(project)
        marker = project / '.forked_from'
        if not marker.is_file():
            break
        with marker.open(encoding='utf-8') as f:
            project = Path(f.readline().strip())
        if not project.is_absolute():
            break
        if project.name == 'core':
            local = project.parent / 'projects.local.md'
            if local.is_file():
                match = re.search(r'^engines:[ \t]*(.+)$', local.read_text(encoding='utf-8', errors='replace'), re.M | re.I)
                if match:
                    return Path(match.group(1).strip())
            break
    return Path.home() / 'splat-engines'


def read_scene(parser, name, place):
    cfg = json.loads(SCENE.read_bytes())
    places = [cfg, *cfg.get('places', [])]
    names = [p.get('name', 'first' if i == 0 else f'place{i}') for i, p in enumerate(places)]
    if name:
        if name in names or name == 'scene':
            parser.error(f'the film already has a place called "{name}"')
        return cfg, len(places), name
    k = int(place) if place.isdigit() else names.index(place) if place in names else -1
    if not 0 <= k < len(places):
        parser.error(f'no place "{place}" in src/scene.json')
    return cfg, k, names[k]


def reach(path):
    """Return the 99.9th and 0.1th percentiles of distance from the capture origin."""
    lines = scanin._header(path)
    count, width = scanin._plain(lines)
    if not count or path.stat().st_size < sum(map(len, lines)) + count * width * 4:
        raise scanin.ScanError('Empty or truncated sky PLY')
    props = [line.split()[-1].decode() for line in lines if line.startswith(b'property ')]
    # Keep the original float32 norm. Higher precision can change the rounded far plane.
    d = np.memmap(path, dtype=np.float32, mode='r', offset=sum(map(len, lines)), shape=(count, width))
    P = {p: i for i, p in enumerate(props)}
    r = np.linalg.norm(np.stack([np.array(d[:, P[k]]) for k in 'xyz'], 1), axis=1)
    if not np.isfinite(r).all():
        raise scanin.ScanError('Non-finite position in sky PLY')
    return float(np.percentile(r, 99.9)), float(np.percentile(r, 0.1))


def save(cfg, links):
    # On Windows a read-only source also makes its hard link read-only. Check every
    # destination before linking anything, since such a link may resist rollback.
    pending = []
    volume = PUBLIC.stat().st_dev
    for src, name in links:
        dst = PUBLIC / name
        if os.path.lexists(dst):
            if dst.samefile(src):
                continue
            raise scanin.ScanError(f'public/{name} already exists and is another file')
        if src.stat().st_dev != volume:
            raise scanin.ScanError(f'Cannot hard-link {src} across volumes into public/')
        pending.append((src, dst))
    if os.name == 'nt' and not os.access(SCENE, os.W_OK):
        raise scanin.ScanError('src/scene.json is read-only')
    # Short lists of numbers (rot, C, A, N, at, face) stay on one line.
    text = re.sub(r'\[\s*((?:-?[\d.eE+-]+,\s*)*-?[\d.eE+-]+)\s*\]', lambda m: '[' + re.sub(r'\s+', ' ', m.group(1)) + ']',
                  json.dumps(cfg, indent=2))
    created = []
    temp = None
    try:
        with tempfile.NamedTemporaryFile('w', dir=SCENE.parent, encoding='utf-8', newline='\n', delete=False) as f:
            temp = Path(f.name)
            f.write(text + '\n')
        shutil.copymode(SCENE, temp)
        for src, dst in pending:
            os.link(src, dst)
            created.append(dst)
        temp.replace(SCENE)
    except BaseException:
        for dst in created:
            dst.unlink(missing_ok=True)
        raise
    finally:
        if temp:
            temp.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('name', nargs='?')
    parser.add_argument('capture', nargs='?', type=os.path.abspath)
    parser.add_argument('--sky', type=os.path.abspath)
    parser.add_argument('--place')
    parser.add_argument('--lod', type=int)
    args = parser.parse_args()
    name = args.name
    if bool(name) != bool(args.capture) or not (name or args.sky):
        parser.error('give a name and capture, or --sky for an existing place')
    if name and not re.fullmatch(r'[A-Za-z0-9_-]+', name):
        parser.error('the name may only use letters, digits, - and _')
    if name and args.place is not None:
        parser.error('--place selects an existing place for --sky')
    if args.lod is not None and args.lod < 0:
        parser.error('--lod must be non-negative')
    place = args.place if args.place is not None else '0'
    read_scene(parser, name, place)
    if args.sky:
        scanin.detect(args.sky)
    store = engine_store()
    sky = None
    if name:
        capture = scanin.prepare(args.capture, ROOT.parent, lod=args.lod, store=store, extract_sky=not args.sky)
        sky = capture.sky
    if args.sky:
        sky = scanin.prepare(args.sky, ROOT.parent, lod=None if name else args.lod, store=store, extract_sky=False).ply
    if sky:
        far, near = reach(sky)

    # The review window can edit this file while conversion or sky measurement runs.
    cfg, k, place_name = read_scene(parser, name, place)
    links = []
    if name:
        target = {
            'name': name,
            'file': f'{name}.ply',
            'ply': capture.ply.as_posix(),
            'scale': 1.0, 'flipX': False, 'rot': [0, 0, 0], 'floor': 0,
            'room': {'C': [0, 0], 'A': [1, 0], 'N': [0, 1], 'note': 'TODO: say what C is, and where A and N point'},
        }
        if capture.converted:
            target['source'] = dict(file=Path(args.capture).as_posix(), format=capture.format, lod=capture.lod)
        links.append((capture.ply, target['file']))
        cfg.setdefault('places', []).append(target)
        cfg.setdefault('portals', [])
    else:
        target = cfg['places'][k - 1] if k else cfg
    if sky:
        target['sky'] = f'{place_name}_sky.ply' if k else 'scene_sky.ply'
        links.append((sky, target['sky']))
        # Keep skyNear in capture units. fxcheck applies the surveyed scale later.
        target['skyNear'] = round(near, 1)
        print(f'the sky begins {near:.0f} capture units out ("skyNear")')
        far *= float(target.get('scale', 1.0))
        need = float(np.ceil(far * 2.5 / 1000) * 1000)
        if cfg.get('far', 200) < need:
            cfg['far'] = need
            print(f'the sky reaches {far:.0f} m: "far" set to {need:.0f}')
    save(cfg, links)
    if name:
        print(f'place {k} "{name}": public/{target["file"]} -> {target["ply"]} (hard link)')
        print(f'  survey it with --place {name} (its scale, rot, floor and room in src/scene.json), then add the portal that')
        print('  leads to it to "portals" and its clock to src/blocking.ts PORTAL_KEYS')
        print('  a capture more than about 200 m across: also set "extSplats": true in src/scene.json')
    if sky:
        print(f'sky of {place_name}: public/{target["sky"]} (hard link)')


if __name__ == '__main__':
    sys.stdout.reconfigure(errors='backslashreplace')
    try:
        main()
    except (OSError, ValueError, scanin.ScanError) as exc:
        sys.exit(f'addplace: {exc}')
