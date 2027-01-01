"""Prepare a new disposable project hard-linked to radix-room for the first-walk trial.

Run under the shared lock for the two sparse CPU survey projections. No inspection
records or approvals are written. The surveyor must actually inspect the stills.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
import sys

SKILL = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(SKILL / 'core/tools'))
from survey_status import inventory

FIXTURE = SKILL / 'review/test/fixtures/radix-room'
# From make-synthetic-ply.py. Standing points are operator choices on its floor.
ANCHORS = {'open side': [-0.4, 0, 0.45], 'turn spot': [2.1, 0, 0.32],
           'pedestal': [3.8, 1.34, 0], 'wall panel': [2.4, 1.4, -1.94]}
INTENT = {'brief': 'Start near the open side, pause facing the pedestal, then turn toward the wall panel.',
          'start': 'open side', 'end': 'turn spot', 'subject': 'pedestal', 'reveal': 'wall panel', 'duration': 15}


def view(start, aim):
    x, _, z = ANCHORS[start]
    a, y, b = ANCHORS[aim]
    h = 1.64
    return dict(x=x, h=h, z=z, yaw=math.degrees(math.atan2(b-z, a-x)),
                pitch=math.degrees(math.atan2(y-h, math.hypot(a-x, b-z))), hfov=72)


def project(payload, camera, path):
    """Opaque SH0 points, back to front. These are scouting views, not engine output."""
    import numpy as np
    from PIL import Image, ImageDraw
    pts = np.frombuffer(payload.split(b'end_header\n', 1)[1], dtype='<f4').reshape(-1, 14)
    a, b = map(math.radians, (camera['yaw'], camera['pitch']))
    side = np.array([-math.sin(a), 0, math.cos(a)])
    forward = np.array([math.cos(a)*math.cos(b), math.sin(b), math.sin(a)*math.cos(b)])
    up = np.cross(side, forward)
    pos = pts[:, :3] - [camera[k] for k in ('x', 'h', 'z')]
    focal = 480 / math.tan(math.radians(camera['hfov']/2))
    depth = pos @ forward
    image = Image.new('RGB', (960, 540), '#161922')
    draw = ImageDraw.Draw(image)
    for i in np.argsort(-depth):
        if depth[i] < 0.1:
            break
        f = focal / depth[i]
        x, y = 480 + f*(pos[i] @ side), 270 - f*(pos[i] @ up)
        radii = np.exp(pts[i, 7:10])
        w, h = [max(1, 1.2 * f * np.linalg.norm(axis*radii)) for axis in (side, up)]
        rgb = tuple(np.clip(255*(0.5+0.28209479*pts[i, 3:6]), 0, 255).astype(int))
        draw.ellipse((x-w, y-h, x+w, y+h), fill=rgb)
    image.save(path)


def prepare(root, *, stills=True, anchors=True):
    scan = root / 'public/scene.ply'
    if not scan.samefile(FIXTURE / 'public/scene.ply'):
        raise ValueError('Only a hard link to the bundled synthetic room is accepted')
    payload = scan.read_bytes()
    if hashlib.sha256(payload).hexdigest() != '5fa73aa8ccc3394aa7b1499dbc59cc1260ccae9e3cfcf9afe2d79e3edc7a0f86':
        raise ValueError('The fixture changed, check its generator')
    scene, survey = root / 'src/scene.json', root / 'src/generated/survey.json'
    brief = root / 'walk-brief.json'
    intent = json.loads(brief.read_bytes()) if brief.exists() else INTENT.copy()
    if 'TODO' not in json.loads(scene.read_bytes()) or json.loads(survey.read_bytes()) or intent.get('anchors'):
        raise ValueError('Use a new starter with empty survey views and no confirmed points')
    views = [view('open side', 'pedestal'), view('turn spot', 'wall panel')]
    if stills:
        out = root / 'tools/out'
        out.mkdir(parents=True, exist_ok=True)
        for i, camera in enumerate(views):
            project(payload, camera, out / f'walk-survey-{i}.png')
    for path, data in [(scene, (FIXTURE / 'src/scene.json').read_bytes()), (survey, json.dumps(views).encode())]:
        tmp = path.with_suffix('.walk.tmp')
        with tmp.open('xb') as fh:
            fh.write(data)
        tmp.replace(path)
    if anchors:
        intent.update(anchors=ANCHORS, anchorSignature=inventory(root)['signature'])
        tmp = brief.with_suffix('.walk.tmp')
        with tmp.open('x', encoding='utf-8') as fh:
            json.dump(intent, fh, indent=2)
        tmp.replace(brief)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('project', type=Path)
    parser.add_argument('--no-stills', action='store_true')
    parser.add_argument('--no-anchors', action='store_true')
    args = parser.parse_args()
    prepare(args.project.resolve(), stills=not args.no_stills, anchors=not args.no_anchors)
