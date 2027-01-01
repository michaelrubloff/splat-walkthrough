"""Stage, measure and rank walking drafts for one already calibrated ordinary room.

python -I -B tools/first_walk.py --project <trusted project> --out <new folder> [--node node]
The project supplies the walk-brief.json intent, reviewed survey, camera model and scan.
The caller owns installation, source-version reconciliation and undo. This process writes
only to --out and the standard shared splat cache, never to the film's source.
"""
import argparse
from collections import Counter
import hashlib
import heapq
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

import numpy as np
from scipy import ndimage
from scipy.spatial import cKDTree

SKILL = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SKILL / 'core/tools'))
from survey_status import inventory

RES = .05  # world x,z grid, metres
MIN_CLEARANCE = .30
STEP_REASON = ('Plan walk handles one room on one level. This route changes height. '
               'The assistant can lay it out by hand.')


def check(condition, message):
    if not condition:
        raise ValueError(message)


def read(path):
    return json.loads(path.read_bytes())


def progress(phase, message):
    print(json.dumps(dict(phase=phase, message=message)), flush=True)


def finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def vector(v, n):
    return isinstance(v, list) and len(v) == n and all(finite(x) for x in v)


def inputs(root, report):
    info = inventory(root)
    cfg = read(root / 'src/scene.json')
    check(info['scan_link'], 'Link the surveyed scan at public/scene.ply.')
    check('TODO' not in cfg and finite(cfg.get('scale')) and cfg['scale'] > 0
          and vector(cfg.get('rot', [0, 0, 0]), 3)
          and finite(cfg.get('floor')), 'Calibrate scale and floor in src/scene.json first.')
    check(not cfg.get('places') and not cfg.get('portals') and not cfg.get('added'),
          'Plan one room at a time. This draft cannot check portals or added layers.')
    room = cfg['room']
    check(all(vector(room[k], 2) for k in ('C', 'A', 'N')), 'Set the room origin and axes in scene.json.')
    check(not str(room.get('note', '')).lstrip().upper().startswith('TODO'),
          'Confirm the room axes and scale source in the survey.')
    check(all(abs(math.hypot(*room[k])-1) < .001 for k in ('A', 'N'))
          and abs(np.dot(room['A'], room['N'])) < .001, 'Calibrate two perpendicular unit room axes.')
    check((root / cfg['ply']).samefile(root / 'public/scene.ply'), 'The calibrated file and linked scan differ.')
    coverage = info['survey']
    check(coverage['inspection_complete'], 'Inspect the current survey views and resolve uncertain views before planning.')
    if coverage['people_found']:
        report['warnings'].append('People were identified. Resolve permissions before sending any frames.')
    intent = read(root / 'walk-brief.json')
    check(isinstance(intent, dict) and isinstance(intent.get('brief'), str) and intent['brief'].strip(),
          'Add the initial brief in walk-brief.json.')
    duration = intent.get('duration')
    check(duration is None or (finite(duration) and 0 < duration <= 120), 'Choose a duration from above 0 to 120 seconds.')
    anchors = intent.get('anchors') or {}
    check(isinstance(anchors, dict), 'Mark the start and end points in Review.')
    points = {}
    for role in ('start', 'end', 'subject', 'reveal'):
        label = intent.get(role)
        if not label and role in ('subject', 'reveal'):
            continue
        check(isinstance(label, str) and label.strip() and len(label) <= 160, f'Name a {role} for this draft.')
        point = anchors.get(label)
        check(vector(point, 3), f'Mark {label} on the calibrated preview.')
        points[role] = np.asarray(point, dtype=float)
    check(intent.get('anchorSignature') == info['signature'],
          'The scan, calibration or survey changed. Confirm the marked points again.')
    report['anchorSignature'] = info['signature']
    report['requestedDuration'] = duration
    report['anchors'] = {k: {'label': intent[k], 'world': p.tolist()} for k, p in points.items()}
    views = read(root / 'src/generated/survey.json')
    check(all(isinstance(v, dict) and vector([v.get(k) for k in ('x', 'h', 'z', 'yaw', 'pitch', 'hfov')], 6)
              and 0 < v['hfov'] < 180 for v in views), 'Make valid calibrated survey views with mkviews.py.')
    return intent, points, views


def forward(yaw, pitch):
    return np.stack([np.cos(yaw)*np.cos(pitch), np.sin(pitch), np.sin(yaw)*np.cos(pitch)], axis=-1)


class Room:
    """Regenerate the plan from this scan. The standard plan.py noise filter can
    erase thin walls in sparse captures. Retain isolated opaque points instead.
    Treat unobserved floor as unsafe, even if there's no observed wall there.
    """
    def __init__(self, scene, stairs, points):
        self.scene = scene
        w = scene.world(min_op=.35)
        xyz = np.column_stack([w['x'], w['h'], w['z']])
        xyz = xyz[np.isfinite(xyz).all(axis=1)]
        check(len(xyz) > 0, 'No usable geometry. Check the scan and calibration.')
        self.space = cKDTree(xyz)
        ends = np.array([points[k][[0, 2]] for k in ('start', 'end')])
        check(.45 <= math.dist(*ends) <= 20, 'Choose distinct standing points 0.45–20 m apart in one room.')
        self.origin = ends.min(axis=0) - 4
        nx, nz = np.ceil((ends.max(axis=0) + 4 - self.origin) / RES).astype(int)
        self.shape = (nz, nx)
        floor, grid = stairs.load_floor()
        fi = self.cells(xyz[:, [0, 2]])
        mask = self.in_bounds(fi)
        fi, xyz = fi[mask], xyz[mask]
        self.height = np.zeros(self.shape)
        if floor['nx']:
            z, x = np.indices(self.shape)
            self.height = stairs.floor_at(floor, grid, *(self.origin[:, None, None] + RES * (np.array([x, z]) + .5)))
        rel = xyz[:, 1] - self.height[tuple(fi.T)]

        def raster(which):
            hits = np.zeros(self.shape, bool)
            hits[tuple(fi[which].T)] = True
            return hits

        samples = raster(np.abs(rel) <= .065)
        check(samples.any(), 'No measured floor near the anchors. Check the scale and level the floor.')
        observed = np.isfinite(self.height) & (ndimage.distance_transform_edt(~samples) * RES <= .20)
        obstacle = raster((rel > .15) & (rel < 2.2))
        self.observed, self.obstacle = observed, obstacle
        self.clear = np.maximum(0, ndimage.distance_transform_edt(observed & ~obstacle) * RES - RES*math.sqrt(2))
        self.evidence = {'floorSamples': int(samples.sum()), 'obstacleCells': int(obstacle.sum()),
                         'gridMetres': RES, 'floor': 'height map' if floor['nx'] else 'level, verified against scan'}

    def cells(self, xz):
        return np.floor((xz - self.origin) / RES).astype(int)[..., ::-1]

    def in_bounds(self, cells):
        return np.all((cells >= 0) & (cells < self.shape), axis=-1)

    def distances(self, xz):
        ij = self.cells(xz)
        result = np.zeros(len(ij))
        valid = self.in_bounds(ij)
        result[valid] = self.clear[tuple(ij[valid].T)]
        return result

    def inspected(self, label, point, views):
        check(self.space.query(point)[0] <= .18, f'Mark {label} on a measured surface in the scan.')
        for i, v in enumerate(views):
            pose = [v[k] for k in ('x', 'h', 'z', 'yaw', 'pitch', 'hfov')]
            eye = np.array(pose[:3])
            direction = point - eye
            a, b = np.radians(pose[3:5])
            fwd = forward(a, b)
            right = np.array([-np.sin(a), 0, np.cos(a)])
            half = np.dot(direction, fwd) * math.tan(math.radians(v['hfov']/2))
            # Survey is 16:9. Do not claim recognition, only a line of sight to a confirmed point.
            if abs(direction @ right) > half or abs(direction @ np.cross(right, fwd)) > half*9/16:
                continue
            if not self.obstructed(eye, point):
                return i
        raise ValueError(f'Inspect a survey view facing {label} with a clear line of sight, then confirm the point.')

    def obstructed(self, eye, point):
        length = np.linalg.norm(point - eye)
        ray = eye + np.arange(.08, length - .24, .04)[:, None] * (point - eye) / max(.001, length)
        return bool(np.any(self.space.query(ray, distance_upper_bound=.085)[0] < .085))

    def visible(self, a, b, margin):
        line = np.linspace(a, b, 2 + int(math.dist(a, b) / (RES / 2)))
        return self.distances(line).min() >= margin

    def route(self, a, b, margin):
        """Clearance-weighted A* as in routefind.py, including both exact endpoints."""
        start, end = map(tuple, self.cells([a, b]))
        if min(self.clear[start], self.clear[end]) < margin:
            return None
        q, previous, cost = [(0., 0., start)], {}, {start: 0.}
        while q:
            _, g, p = heapq.heappop(q)
            if g > cost[p]:
                continue
            if p == end:
                break
            for di, dj in ((1,0), (-1,0), (0,1), (0,-1), (1,1), (1,-1), (-1,1), (-1,-1)):
                i, j = n = (p[0]+di, p[1]+dj)
                if not (0 <= i < self.shape[0] and 0 <= j < self.shape[1]) or self.clear[n] < margin:
                    continue
                if di and dj and min(self.clear[p[0],j], self.clear[i,p[1]]) < margin:
                    continue
                new = g + math.hypot(di, dj)*(1 + .6/(self.clear[n]+.05))
                if new < cost.get(n, math.inf):
                    previous[n], cost[n] = p, new
                    heapq.heappush(q, (new + math.dist(n, end), new, n))
        if end not in previous:
            return None
        path = [end]
        while path[-1] != start:
            path.append(previous[path[-1]])
        xz = self.origin + (np.array(path[::-1])[:, ::-1] + .5)*RES
        xz[0], xz[-1] = a, b
        kept = [xz[0]]
        for i in range(2, len(xz)):
            if not self.visible(kept[-1], xz[i], margin):
                kept.append(xz[i-1])
        return kept + [xz[-1]]


def drafts(intent, points, room, views, report):
    def uv(p):
        return [round(float(x), 5) for x in room.scene.to_uv(*p)]

    plan = {'subjects': [], 'opening': 'path', 'routes': [], 'duration': intent.get('duration')}
    reserved = {'path', 'constructor', 'prototype'}
    for k in ('subject', 'reveal'):
        if k not in points:
            continue
        point = points[k]
        report['anchors'][k]['view'] = room.inspected(intent[k], point, views)
        name = re.sub('[^a-z0-9]+', '_', intent[k].lower()).strip('_')[:36]
        if name in reserved or not name or not name[0].isalpha():
            name = k + '_' + name
        reserved.add(name)
        plan['subjects'].append(dict(name=name, point=[*uv(point[[0, 2]]), float(point[1])]))
        plan['opening' if k == 'subject' else 'reveal'] = name
    for k in ('start', 'end'):
        cell = tuple(room.cells(points[k][[0, 2]]))
        check(abs(points[k][1] - room.height[cell]) < .20 and room.clear[cell] >= MIN_CLEARANCE,
              f'Mark {intent[k]} on observed floor at least 30 cm from obstacles and unscanned edges.')
    a, b = [points[k][[0, 2]] for k in ('start', 'end')]
    if room.visible(a, b, .45):
        paths = [[a, b]]
    else:
        if not room.visible(a, b, MIN_CLEARANCE):
            report['rejected'].append('Direct route crosses an obstacle or unsupported floor.')
        paths = [p for m in (.52, .35, MIN_CLEARANCE) if (p := room.route(a, b, m))]
        check(paths, 'No clear path across observed floor. Move an endpoint or inspect the blocked passage.')
        paths = [paths[0], paths[-1]] if len(paths) > 1 and not np.array_equal(paths[0], paths[-1]) else [paths[0]]
    for path in paths:
        check(len(path) < 24, 'Too many tight corners. Mark a shorter route in one open room.')
        for speed in (.50, .60, .42, .70):
            route = [dict(zip(('u', 'v'), uv(p))) for p in path]
            route[0]['dwell'] = 1.2
            for step in route[1:]:
                step['speed'] = speed
            plan['routes'].append(route)
    return plan


def measure(tl, room, *, issues=None):
    """Check the exported camera on every frame. Visibility and focus use point
    samples and are only proxies for the final rasterized splats.
    """
    pf, fps = tl['perFrame'], tl['fps']

    def field(k):
        arr = np.array([f[k] for f in pf], dtype=float)
        check(np.isfinite(arr).all(), 'The exported camera has invalid ' + k + ' samples.')
        return arr

    def smooth(arr, kernel):
        return np.convolve(np.pad(arr, len(kernel)//2, mode='edge'), kernel/kernel.sum(), mode='valid')

    check(len(pf) == tl['frames'] and len(pf) >= fps, 'Incomplete camera timeline.')
    eye = np.column_stack([field(k) for k in 'xyz'])
    feet = np.column_stack([field('bx'), field('bz')])
    clearance = room.distances(feet)
    clear = clearance.min()
    floor = field('floor')
    y = field('y') - floor
    yaw, pitch = np.unwrap(field('yaw')), field('pitch')
    # Same 0.5 s angular smoothing and 7-frame near-stop window as turncheck.py.
    window = np.hanning((int(.5 * fps) | 1) + 2)[1:-1]
    sy, sp = smooth(yaw, window), smooth(pitch, window)
    angular = np.degrees(np.hypot(np.gradient(sy)*np.cos(sp), np.gradient(sp))) * fps
    speed = np.linalg.norm(np.gradient(eye[:, [0, 2]], axis=0)*fps, axis=1)
    acceleration = np.gradient(smooth(speed, np.ones(7)))*fps
    turn = angular.max()
    peak = np.abs(acceleration).max()
    # camheight.mts judges near-level views. Downward tilts lower the wrist.
    level = y[abs(np.degrees(pitch)) <= 6]
    height = np.quantile(level if len(level) >= 30 else y, .5, method='lower')
    proximity = room.space.query(eye)[0]
    near = proximity.min()
    direction = forward(yaw, pitch)
    focus, pupil = field('focus'), field('pupilMm')
    check(focus.min() > 0, 'Invalid focus distances.')
    problems = []
    def flag(mask, kind, message):
        bad = np.flatnonzero(mask)
        if len(bad):
            problems.append(message)
            if issues is not None:
                issues.append(dict(kind=kind, frame=int(bad[0]), message=message))

    flag(clearance < MIN_CLEARANCE, 'clearance', 'body passes too close to an obstacle or unobserved floor')
    flag(proximity < .35, 'clip', 'camera clips or passes too close to a surface')
    flag(abs(np.diff(floor, prepend=floor[0])) > .06, 'height',
         STEP_REASON if issues is None else 'Check the floor step along this route.')
    outside = (y < 1.35) | (y > 1.90)
    if outside.any():
        first = np.flatnonzero(outside)[0]
        flag(outside, 'height', f'The lens height of {y[first]:.3f} m is outside the range of 1.35 to 1.90 m.')
    elif 'requestedHeight' not in tl and not 1.62 <= height <= 1.68:
        flag(True, 'height', f'The median lens height of {height:.3f} m is outside the default range of 1.62 to 1.68 m.')
    flag(angular > tl.get('turnCap', 30), 'turn', f'turn reaches {turn:.1f}°/s')
    flag(np.abs(acceleration) > 1, 'braking', f'braking or step surge reaches {peak:.2f} m/s²')
    flag(field('speed') > .85, 'pace', 'indoor walking speed exceeds 0.85 m/s')
    width, height_px = tl['size']
    half = math.tan(math.radians(tl['hfov'] / 2))
    subjects = {s['name']: np.array([s[k] for k in 'xyz']) for s in tl['subjects']}

    def check_aim(name, f, *, held=False):
        target = subjects[name]
        to = target - eye[f]
        depth = to @ direction[f]
        right = np.array([-math.sin(yaw[f]), 0, math.cos(yaw[f])])
        up = np.cross(right, direction[f])
        off = math.degrees(math.atan2(math.hypot(to @ right, to @ up), depth))
        visible = depth > 0 and abs(to @ right) < half*depth and abs(to @ up) < half*depth*height_px/width
        occluded = room.obstructed(eye[f], target)
        if (not held and off > 3) or not visible or occluded:
            message = f'{name} hidden or off center at frame {f}'
            problems.append(message)
            if issues is not None:
                issues.append(dict(kind='sightline', frame=f, message=message))
        return dict(target=name, frame=f, errorDegrees=round(off, 2), occluded=occluded,
                    focusErrorMetres=round(float(abs(focus[f]-np.linalg.norm(to))), 3))

    aim = []
    for look in tl['looks']:
        settle = max(1.2, look['t'] + look['dur'] + .5)
        if settle + .75 > len(pf) / fps:
            problems.append('insufficient time to settle on ' + look['target'])
            if issues is not None:
                minimum = math.ceil((settle + .75)*fps) / fps
                issues.append(dict(kind='settle', frame=min(len(pf)-1, round(look['t'] * fps)),
                                   message=f'{problems[-1]}. Allow at least {minimum:.2f} s for this timing.'))
        elif look['target'] in subjects:
            aim.append(check_aim(look['target'], round(settle * fps)))
    # A line of sight at the opening doesn't establish one after the approach.
    # Sample the settled pause before the next gaze key, while still facing the first subject.
    pause = None
    if len(tl['stops']) == 2 and tl['looks'] and tl['looks'][0]['target'] in subjects:
        held = round((tl['stops'][1]['arr'] + .4) * fps)
        next_turn = tl['looks'][1]['t'] if len(tl['looks']) > 1 else tl['durationS']
        if held < min(len(pf), next_turn * fps):
            pause = check_aim(tl['looks'][0]['target'], held)
    if issues is not None:
        # Re-evaluate every settled pause frame, including intermediate stops.
        # A brief loss of sight can occur even if the first and last rays pass.
        for stop in tl['stops']:
            for f in range(math.ceil(stop['arr'] * fps), min(len(pf), math.ceil(stop['dep'] * fps))):
                key = next((k for k in reversed(tl['looks']) if k['t'] <= f / fps), None)
                if key and key['target'] in subjects and key['t'] + key['dur'] <= f / fps:
                    before = len(issues)
                    check_aim(key['target'], f, held=True)
                    if len(issues) > before:
                        break
    # Estimate nearest visible center at 5 cm increments. A sparse scan can miss
    # a ray. Always count unknowns separately from sharp frames.
    ts = np.arange(.1, 10.01, .05)
    hit_depth = np.full(len(pf), np.nan)
    for first in range(0, len(pf), 240):
        sl = slice(first, first+240)
        ray = eye[sl, None] + direction[sl, None]*ts[:, None]
        hits = room.space.query(ray, distance_upper_bound=.105)[0] <= .105
        hit_depth[sl] = np.where(hits.any(axis=1), ts[hits.argmax(axis=1)], np.nan)
    flag(hit_depth < .6, 'clip', 'center view comes within 60 cm of a surface')
    # As in focuscheck.py, at the saved shape's 1080p size and a 20% sharp band.
    blur = (width/(2*half)) * pupil / (4000*focus) * np.maximum(0, abs(hit_depth-focus)/hit_depth-.2)
    metrics = dict(duration=len(pf)/fps, frames=len(pf), shape=tl['shape'], length=tl['routeLen'],
                   clearance=clear, nearestLens=near, lensHeight=height, peakSpeed=field('speed').max(),
                   turn=turn, braking=-acceleration.min(), acceleration=peak, aim=aim, pause=pause,
                   focusSource=tl['focusSource'], blurOver2px=int((blur > 2).sum()),
                   noDepth=int(np.isnan(hit_depth).sum()), stops=tl['stops'], looks=tl['looks'])
    return {k: round(float(v), 4) if isinstance(v, (np.floating, float)) else v
            for k, v in metrics.items()}, problems


def stamp(root):
    names = ['walk-brief.json', 'tools/out/survey-review.json', 'src/blocking.ts', 'src/motion.ts',
             'src/room.ts', 'src/shape.ts', 'src/places.ts', 'src/floor.ts',
             'src/generated/floor.json', 'src/generated/afdepth.json']
    return {name: hashlib.sha256((root / name).read_bytes()).hexdigest() for name in names}


def rejection_reason(problems):
    # Ties keep the order of the candidates. The details list every pace separately.
    reasons = Counter(problem.rstrip('.') for problem in problems)
    summary = '. '.join(reason for reason, _ in reasons.most_common(3))
    extra = len(reasons) - 3
    if extra > 0:
        summary += f'. {extra} more reason' + ('s' if extra > 1 else '') + ' in the details'
    return 'No draft passed. ' + summary + '. Review the marked points.'


def plan_walk(root, temp, node, report):
    progress('planning', 'Checking marked points and measuring floor clearance')
    intent, points, views = inputs(root, report)
    report['sources'] = stamp(root)
    # The generated project's scene module owns its calibration, floor and shared cache.
    sys.path.insert(0, str(root / 'tools'))
    import scene
    import stairs
    room = Room(scene, stairs, points)
    report['geometry'] = room.evidence
    plan = drafts(intent, points, room, views, report)
    plan['fromStarter'] = bool(intent.get('starterHash'))
    (temp / 'plan.json').write_text(json.dumps(plan, allow_nan=False), encoding='utf8')
    progress('validation', 'Checking the exported camera at ' + str(len(plan['routes'])) + ' candidate paces')
    result = subprocess.run([node, SKILL / 'review/scripts/first-walk.mts', root, temp],
                            cwd=root, capture_output=True, timeout=50)
    if result.returncode:
        log = result.stderr.decode('utf8', errors='replace')
        reason = next((line for line in log.splitlines() if 'Error:' in line), 'Check the project and Review dependencies.')
        raise ValueError('Could not export a walking draft. ' + reason[:220])
    metrics, problems = measure(read(temp / 'control.json'), room)
    report['control'] = dict(metrics=metrics, problems=problems)
    report['candidates'] = []
    feasible = []
    failures = report['rejected'].copy()
    for i, route in enumerate(plan['routes']):
        name = f'Route {i//4+1} at {route[-1]["speed"]:.2f} m/s'
        if (temp / f'{i}.error').exists():
            failure = (temp / f'{i}.error').read_text(encoding='utf8')
            report['rejected'].append(name + ' — ' + failure)
            failures.append(failure)
            continue
        tl = read(temp / f'{i}.json')
        m, reasons = measure(tl, room)
        row = dict(name=name, metrics=m, problems=reasons, waypoints=tl['waypoints'])
        report['candidates'].append(row)
        if reasons:
            report['rejected'].append(name + ' — ' + ' · '.join(reasons))
            failures.extend(reasons)
            continue
        error = abs(m['duration'] - intent['duration']) if intent.get('duration') else 0
        rank = (error, abs(route[-1]['speed'] - .5), m['acceleration'], m['turn'], -m['clearance'])
        feasible.append((rank, i, row))
    if not feasible:
        raise ValueError(rejection_reason(failures))
    rank, i, best = min(feasible)
    metrics = best['metrics']
    report['selected'] = best['name']
    report['metrics'] = metrics
    report['reason'] = f'Walk {metrics["length"]:.2f} m from {intent["start"]} to {intent["end"]}.'
    if intent.get('subject'):
        report['reason'] += ' Face ' + intent['subject'] + '.'
    if intent.get('reveal'):
        report['reason'] += ' Turn toward ' + intent['reveal'] + '.'
    if rank[0] > 1/30:
        report['warnings'].append(f'{intent["duration"]:g} s is too short at the tested paces. '
                                  f'{metrics["duration"]:g} s preserves braking and time to settle.')
    if intent.get('shape') and metrics['shape'] != intent['shape']:
        report['warnings'].append(f'Kept the current {metrics["shape"]} framing. The brief requested {intent["shape"]}.')
    report['warnings'].append(f'Estimated center blur over 2 px on {metrics["blurOver2px"]} frames, '
                              f'{metrics["noDepth"]} without depth. Rebuild autofocus and check at 1080p.')
    report['warnings'].append('Clearance and sightlines use splat centers. Check edges, motion and people before sharing.')
    check(report['sources'] == stamp(root) and report['anchorSignature'] == inventory(root)['signature'],
          'Inputs changed during planning. Recheck the marked points and retry.')
    return (temp / f'{i}.ts').read_bytes()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--project', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--node', default='node')
    args = parser.parse_args()
    root, out = args.project.resolve(), args.out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    if any(out.iterdir()):
        parser.error('Choose an empty staging folder.')
    report = dict(status='blocked', reason='', rejected=[], warnings=[])
    try:
        os.chdir(root)
        with tempfile.TemporaryDirectory(dir=out) as scratch:
            code = plan_walk(root, Path(scratch), args.node, report)
        with (out / 'blocking.ts').open('xb') as out_file:
            out_file.write(code)
        report['status'] = 'ready'
    except (OSError, ValueError, KeyError, TypeError, ImportError, subprocess.TimeoutExpired) as exc:
        report['reason'] = str(exc)
    with (out / 'report.json').open('x', encoding='utf8') as out_file:
        json.dump(report, out_file, allow_nan=False, indent=2)


if __name__ == '__main__':
    main()
