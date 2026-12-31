"""Read-only geometry for Review. Only the private transaction directory is written."""
import json
import math
import os
from pathlib import Path
import sys

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from first_walk import (MIN_CLEARANCE, RES, Room, check, inputs, inventory,
                        measure, read, stamp)


def map_data(room):
    # Keep unobserved cells even when a hole in the floor falls inside a wall.
    grid = np.where(room.obstacle, '#', np.where(room.observed, np.where(
        room.clear < MIN_CLEARANCE, '-', '.'), '?'))
    return dict(rows=[''.join(row) for row in grid], res=RES,
                origin=room.origin.tolist(), geometry=room.evidence)


def detour(room, waypoints, segment):
    a, b = waypoints[segment:segment+2]
    if not room.in_bounds(room.cells([a, b])).all() or math.dist(a, b) < .1:
        return []
    for margin in (.52, .40, .35, MIN_CLEARANCE):
        points = room.route(a, b, margin)
        if points and 2 < len(points) <= 22:
            return [[round(float(n), 5) for n in room.scene.to_uv(*p)] for p in points[1:-1]]
    return []


def validate(room, tl):
    # Test both the sampled walk and phone, including shoulder swings during pivots.
    issues = []
    metrics, _ = measure(tl, room, issues=issues)
    for look in tl['looks']:
        name = look['target']
        if name in ('path', 'pathLow'):
            continue
        target = next((p for p in tl['subjects'] if p['name'] == name), None)
        check(target and room.space.query([target[k] for k in 'xyz'])[0] <= .18,
              f'Pick {name} on a measured surface. No scan point within 18 cm.')
    waypoints = tl['handles']
    for issue in issues:
        f = issue['frame']
        segment = next((i for i, t in enumerate(tl['passes'][1:]) if t >= f/tl['fps']),
                       len(waypoints)-2)
        issue['segment'] = segment
        if issue['kind'] in ('clearance', 'clip'):
            points = detour(room, waypoints, segment)
            if points:
                issue['detour'] = points
            else:
                issue['message'] += '. No clear bypass measured between these handles.'
    issues.sort(key=lambda issue: issue['frame'])
    return dict(metrics=metrics, issues=issues)


def main():
    root = Path.cwd()
    folder = Path(sys.argv[1]).resolve()
    report = dict(warnings=[])
    try:
        _, points, _ = inputs(root, report)
        versions = stamp(root)
        sys.path.insert(0, str(root / 'tools'))
        import scene
        import stairs
        room = Room(scene, stairs, points)
        if (folder / 'timeline.json').exists():
            report.update(validate(room, read(folder / 'timeline.json')))
        else:
            report.update(map_data(room))
        check(versions == stamp(root) and report['anchorSignature'] == inventory(root)['signature'],
              'Inputs changed while measuring the camera. Refresh the map and confirm landmarks again.')
    except (OSError, ValueError, KeyError, TypeError, ImportError) as error:
        report = dict(error=str(error))
    (folder / 'geometry.json').write_text(json.dumps(report, allow_nan=False), encoding='utf8')


if __name__ == '__main__':
    main()
