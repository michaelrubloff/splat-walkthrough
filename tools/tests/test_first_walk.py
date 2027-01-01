"""CPU-only first-walk checks. The ledger is simulated in a disposable test project."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest

for package in ('numpy', 'scipy'):
    if importlib.util.find_spec(package) is None:
        reason = f'Missing Python package: {package}'
        if 'CI' in os.environ:
            raise RuntimeError(reason)
        raise unittest.SkipTest(reason)

import numpy as np

HERE = Path(__file__).resolve().parent
SKILL = HERE.parents[1]
sys.path[:0] = [str(HERE), str(HERE.parent)]
from bounded import Bounded
from first_walk import Room, inputs, inventory, measure, read, rejection_reason, RES, STEP_REASON
from first_walk_room import FIXTURE, prepare


def put(path, obj):
    path.write_text(json.dumps(obj), encoding='utf8')


class FirstWalkTest(unittest.TestCase):
    def setUp(self):
        # The project must hard-link the checkout's fixture even when system temp is on another drive.
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory(dir=SKILL)))
        self.root = self.folder / 'walk'
        self.env = {**os.environ, 'SPLAT_CACHE': str(self.folder / 'cache')}
        result = subprocess.run([sys.executable, '-I', '-B', '-X', 'utf8', SKILL / 'tools/new_scan.py',
                                 '--name', 'walk', '--parent', self.folder,
                                 '--scan', FIXTURE / 'public/scene.ply'], env=self.env, capture_output=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.brief = self.root / 'walk-brief.json'
        self.scene = self.root / 'src/scene.json'
        self.blocking = self.root / 'src/blocking.ts'
        self.ledger = self.root / 'tools/out/survey-review.json'
        self.staged = self.root / 'review/out/test'
        self.candidate = self.staged / 'blocking.ts'
        self.assertTrue((self.root / 'public/scene.ply').samefile(FIXTURE / 'public/scene.ply'))

    def inspect(self):
        prepare(self.root, stills=False)
        inventory(self.root, [0, 1], 'clear', 'Simulated test coverage only')

    def run_planner(self):
        before = self.blocking.read_bytes()
        result = subprocess.run([sys.executable, '-I', '-B', '-X', 'utf8', SKILL / 'tools/first_walk.py',
                                 '--project', self.root, '--out', self.staged], cwd=self.root,
                                env=self.env, capture_output=True, timeout=60)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.blocking.read_bytes(), before)
        report = read(self.staged / 'report.json')
        phases = [json.loads(line)['phase'] for line in result.stdout.splitlines()]
        self.assertEqual(phases[0], 'planning')
        if report['status'] == 'ready':
            self.assertEqual(phases, ['planning', 'validation'])
            self.assertTrue(self.candidate.exists())
        else:
            self.assertFalse(self.candidate.exists())
        return report

    def test_neutral_scale_and_incomplete_survey_cannot_plan(self):
        with self.assertRaisesRegex(ValueError, 'Calibrate'):
            inputs(self.root, {})
        prepare(self.root, stills=False)
        with self.assertRaisesRegex(ValueError, 'Inspect'):
            inputs(self.root, {})
        inventory(self.root, [0, 1], 'uncertain', 'Possible figure')
        with self.assertRaisesRegex(ValueError, 'Inspect'):
            inputs(self.root, {})
        inventory(self.root, [0, 1], 'found', 'Test person at the panel')
        report = {'warnings': []}
        inputs(self.root, report)
        self.assertIn('permissions', report['warnings'][0])

    def test_malformed_ledger_cannot_establish_coverage(self):
        self.inspect()
        record = read(self.ledger)
        for value in ({}, {'people': 'found'}, {'people': 'unknown'}):
            record['views']['1'] = value
            put(self.ledger, record)
            with self.assertRaisesRegex(ValueError, 'Invalid inspection'):
                inventory(self.root)

    def test_recalibrated_points_require_reconfirmation_even_after_survey(self):
        self.inspect()
        put(self.scene, {**read(self.scene), 'scale': 1.05})
        with self.assertRaisesRegex(ValueError, 'Inspect'):
            inputs(self.root, {})
        inventory(self.root, [0, 1], 'clear')
        with self.assertRaisesRegex(ValueError, 'Confirm'):
            inputs(self.root, {})

    def test_removing_todo_invalidates_recorded_views(self):
        prepare(self.root, stills=False)
        original = self.scene.read_bytes()
        put(self.scene, {**read(self.scene), 'TODO': 'Confirm the axes'})
        inventory(self.root, [0, 1], 'clear')
        self.scene.write_bytes(original)
        coverage = inventory(self.root)['survey']
        self.assertTrue(coverage['previous_coverage_invalidated'])
        self.assertEqual(coverage['reviewed'], 0)

    def test_unknown_labels_require_points(self):
        self.inspect()
        put(self.brief, {**read(self.brief), 'reveal': 'balcony'})
        with self.assertRaisesRegex(ValueError, 'Mark balcony'):
            inputs(self.root, {})

    def test_does_not_invent_unsupported_subject(self):
        self.inspect()
        intent = read(self.brief)
        intent['anchors']['wall panel'] = [1.2, 1.3, 0.0]
        put(self.brief, intent)
        r = self.run_planner()
        self.assertIn('measured surface', r['reason'])

    def test_unmeasured_floor_strip_blocks_instead_of_straight_through(self):
        self.inspect()
        # Simulate a hole in the measured floor across the whole width of the room.
        floor = dict(x0=-1, z0=-2, nx=120, nz=80, res=RES, h=[None if i % 120 == 42 else 0 for i in range(120*80)])
        put(self.root / 'src/generated/floor.json', floor)
        r = self.run_planner()
        self.assertIn('No clear path', r['reason'])
        self.assertIn('Direct route', r['rejected'][0])

    @unittest.skipUnless(shutil.which('node') and (SKILL / 'review/node_modules/typescript').is_dir(),
                         'Requires local Review packages and Node')
    def test_export_camera_with_user_setting_and_real_geometry(self):
        self.inspect()
        keep = 'BACKGROUND: Background | null = { color: [0.12, 0.21, 0.36] }'
        text = self.blocking.read_text(encoding='utf8').replace('BACKGROUND: Background | null = null', keep)
        previous = 'existing: at(2.4, -1.94, 1.4), // my named point'
        text = text.replace('export const SUBJ = {', 'export const SUBJ = {\n  ' + previous)
        text = text.replace('Partial<Record<Target, number>> = {};', 'Partial<Record<Target, number>> = {existing: 1.5};')
        self.blocking.write_text(text, encoding='utf8')
        report = self.run_planner()
        self.assertEqual(report['status'], 'ready', report['reason'])
        result = self.candidate.read_text(encoding='utf8')
        for string in (keep, previous, '{existing: 1.5}'):
            self.assertIn(string, result)
        self.assertEqual(report['control']['metrics']['frames'], 288)
        m = report['metrics']
        self.assertEqual((m['duration'], m['frames']), (15, 450))
        self.assertGreater(m['clearance'], .30)
        self.assertGreater(m['nearestLens'], .35)
        self.assertGreaterEqual(m['lensHeight'], 1.62)
        self.assertLessEqual(m['lensHeight'], 1.68)
        self.assertLessEqual(m['turn'], 30)
        self.assertLessEqual(m['acceleration'], 1)
        self.assertGreaterEqual(len(report['candidates']), 3)
        self.assertEqual([l['target'] for l in m['aim']], ['pedestal', 'wall_panel'])
        self.assertEqual(m['pause']['target'], 'pedestal')
        self.assertFalse(m['pause']['occluded'])
        self.assertGreater(m['pause']['frame'], m['stops'][1]['arr'] * 30)
        self.assertLess(m['pause']['frame'], m['looks'][1]['t'] * 30)
        self.assertIn('blurOver2px', m)
        self.assertIn('noDepth', m)
        self.assertTrue(all(l['errorDegrees'] <= 3 for l in m['aim']))
        self.assertTrue(any('autofocus' in w for w in report['warnings']))

    @unittest.skipUnless(shutil.which('node') and (SKILL / 'review/node_modules/typescript').is_dir(),
                         'Requires local Review packages and Node')
    def test_plan_walk_respects_a_chosen_lens_height(self):
        self.inspect()
        with self.blocking.open('a', encoding='utf8') as source:
            source.write('\nexport const WALK_LENS_HEIGHT = 1.75;\n')
        report = self.run_planner()
        self.assertEqual(report['status'], 'ready', report['reason'])
        self.assertIn('WALK_LENS_HEIGHT = 1.75', self.candidate.read_text(encoding='utf8'))
        # The downward gaze lowers the measured lens, still above the default band.
        self.assertGreater(report['metrics']['lensHeight'], 1.68)
        self.assertFalse(any('lens height' in reason for reason in report['control']['problems']))

    @unittest.skipUnless(shutil.which('node') and (SKILL / 'review/node_modules/typescript').is_dir(),
                         'Requires local Review packages and Node')
    def test_moved_stop_offers_a_validated_hold(self):
        self.inspect()
        self.assertEqual(self.run_planner()['status'], 'ready')
        original = self.candidate.read_bytes()
        self.blocking.write_bytes(original)
        script = """
import assert from 'node:assert/strict';
import { buildFilm } from './review/src/film.mts';
import { cameraEdit } from './review/src/studioCamera.mts';
const root = process.argv[1], film = await buildFilm(root);
const move = {kind:'move', index:1, u:2.45, v:.32, keep:true};
let actions;
await assert.rejects(cameraEdit(root, film, move), error => {
  assert.match(error.message, /time to settle.*Hold at handle 2.*turns off Keep total duration/);
  assert.equal(error.issue.kind, 'timing');
  actions = error.issue.actions;
  return true;
});
assert.deepEqual(actions[0], {...move, keep:false});
assert.equal(actions[1].kind, 'hold');
assert.equal(actions[1].keep, false);
const result = await cameraEdit(root, film, actions);
assert.ok(result.frames > film.timeline.frames);
assert.ok(result.source.includes('u: 2.45'));
"""
        result = subprocess.run(['node', '--input-type=module', '-e', script, self.root], cwd=SKILL,
                                env=self.env, capture_output=True, timeout=90)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.blocking.read_bytes(), original)

    @unittest.skipUnless(shutil.which('node') and (SKILL / 'review/node_modules/typescript').is_dir(),
                         'Requires local Review packages and Node')
    def test_existing_subject_name_conflict_never_retargets_other_references(self):
        self.inspect()
        text = self.blocking.read_text(encoding='utf8')
        self.blocking.write_text(text.replace('ahead: at(', 'pedestal: at(1, 1, 1), ahead: at('), encoding='utf8')
        report = self.run_planner()
        self.assertEqual(report['status'], 'blocked')
        self.assertIn('pedestal already points elsewhere', report['reason'])

    @unittest.skipUnless(shutil.which('node') and (SKILL / 'review/node_modules/typescript').is_dir(),
                         'Requires local Review packages and Node')
    def test_short_brief_keeps_shape_and_supplies_feasible_alternative(self):
        self.inspect()
        original = hashlib.sha256(self.blocking.read_bytes()).hexdigest()
        text = self.blocking.read_text(encoding='utf8').replace('SHAPE: Shape = "16:9"', 'SHAPE: Shape = "9:16"')
        self.blocking.write_text(text, encoding='utf8')
        intent = read(self.brief)
        intent['duration'] = 3
        intent['starterHash'] = original
        intent['shape'] = '16:9'
        # Raw text is data, including when translated into a target identifier.
        intent['subject'] = 'p";throw Error("unexpected"); //'
        intent['anchors'][intent['subject']] = intent['anchors'].pop('pedestal')
        put(self.brief, intent)
        report = self.run_planner()
        self.assertEqual(report['status'], 'ready', report['reason'])
        self.assertEqual(report['metrics']['shape'], '9:16')
        self.assertGreater(report['metrics']['duration'], 3)
        self.assertTrue(any('too short' in line for line in report['warnings']))
        self.assertTrue(any('9:16' in line for line in report['warnings']))
        self.assertNotIn(intent['subject'], self.candidate.read_text(encoding='utf8'))
        self.assertNotIn('ahead: at(', self.candidate.read_text(encoding='utf8'))


class HeightTest(Bounded):
    def test_summary_prioritizes_common_reasons_and_counts_other_distinct_reasons(self):
        problems = ['early', 'step', 'turn', 'speed', 'late', 'turn.', 'step', 'turn', 'speed', 'late']
        self.assertEqual(rejection_reason(problems),
                         'No draft passed. turn. step. speed. 2 more reasons in the details. Review the marked points.')

    def test_flat_floor_reports_the_lens_and_keeps_other_failures(self):
        from scipy.spatial import cKDTree
        room = SimpleNamespace(space=cKDTree([[4, 1.75, 0]]), distances=lambda feet: np.ones(len(feet)))
        frames = [dict(x=0, y=1.75, z=0, bx=0, bz=0, floor=0, speed=0, yaw=0, pitch=0, focus=4, pupilMm=40)
                  for _ in range(30)]
        timeline = dict(perFrame=frames, frames=30, fps=30, size=[1920, 1080], shape='16:9', hfov=64,
                        routeLen=0, focusSource='test', subjects=[], looks=[], stops=[])
        _, reasons = measure(timeline, room)
        self.assertEqual(len(reasons), 1)
        self.assertRegex(reasons[0], r'median lens height.*1\.750 m.*1\.62 to 1\.68 m')
        self.assertNotIn('changes height', reasons[0])
        timeline['requestedHeight'] = 1.75
        self.assertEqual(measure(timeline, room)[1], [])
        frames[8]['y'] = 1.91
        issues = []
        _, reasons = measure(timeline, room, issues=issues)
        self.assertRegex(reasons[0], r'lens height.*1\.910 m.*1\.35 to 1\.90 m')
        self.assertNotIn('changes height', reasons[0])
        self.assertEqual(issues[0]['frame'], 8)
        reason = rejection_reason([STEP_REASON, STEP_REASON, reasons[0], 'turn reaches 40°/s'])
        self.assertEqual(reason.count('This route changes height'), 1)
        self.assertIn(reasons[0], reason)
        self.assertIn('turn reaches 40°/s', reason)


class ObstacleTest(unittest.TestCase):
    def test_target_visible_at_start_but_occluded_at_pause_is_rejected(self):
        from scipy.spatial import cKDTree
        # The sightline to (4,1.64,0) starts straight along X. After moving
        # sideways to the stop, the post at (3,1.64,0.5) blocks the subject.
        room = Room.__new__(Room)
        room.space = cKDTree([[4, 1.64, 0], [3, 1.64, .5]])
        room.distances = lambda feet: np.ones(len(feet))
        path = []
        for i in range(240):
            z = np.clip((i - 45) / 120, 0, 1)
            x = 2*z
            path.append(dict(x=x, y=1.64, z=z, bx=x, bz=z, floor=0, speed=.45, yaw=np.arctan2(-z, 4-x),
                             pitch=0, focus=4-x, pupilMm=40))
        timeline = dict(perFrame=path, frames=len(path), fps=30, durationS=8, size=[1920,1080], shape='16:9',
                        hfov=64, routeLen=2.24, focusSource='test', subjects=[dict(name='post', x=4, y=1.64, z=0)],
                        looks=[dict(target='post', t=0, dur=.01)], stops=[dict(arr=0), dict(arr=5.5)])
        result, reasons = measure(timeline, room)
        self.assertFalse(result['aim'][0]['occluded'])
        self.assertTrue(result['pause']['occluded'])
        self.assertIn('post hidden or off center at frame 177', reasons)
        path[120]['floor'] = .12
        _, reasons = measure(timeline, room)
        self.assertIn('Plan walk handles one room on one level. This route changes height. '
                      'The assistant can lay it out by hand.', reasons)

    def test_walk_edit_and_planner_skip_only_invalid_rows(self):
        code = """
import sys
from types import SimpleNamespace
import numpy as np
sys.path.insert(0, sys.argv[1])
import first_walk, walk_edit
assert walk_edit.Room is first_walk.Room
def measure(x):
    scene = SimpleNamespace(world=lambda **_: dict(x=x, h=np.zeros(len(x)), z=np.zeros(len(x))))
    stairs = SimpleNamespace(load_floor=lambda: ({'nx': 0}, None))
    return walk_edit.Room(scene, stairs, {'start': np.zeros(3), 'end': np.array([1, 0, 0])})
room = measure([0, np.inf, 1, np.nan])
assert room.space.n == 2 and walk_edit.map_data(room)['geometry']['floorSamples'] == 2
try:
    measure([np.nan, np.inf])
except ValueError as error:
    assert 'No usable geometry' in str(error)
else:
    raise AssertionError('accepted an empty scan')
"""
        result = subprocess.run([sys.executable, '-I', '-B', '-c', code, SKILL / 'tools'],
                                capture_output=True, timeout=20)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_route_detours_around_sparse_barrier_and_stops_at_closed_wall(self):
        for closed in (False, True):
            floor = np.mgrid[0:6:.1, 0:5:.1].reshape(2, -1)
            wall = np.mgrid[3:3.1:.1, 0:(5 if closed else 3.2):.1].reshape(2, -1)
            world = dict(x=np.r_[floor[0], wall[0]], z=np.r_[floor[1], wall[1]],
                         h=np.r_[np.zeros(floor.shape[1]), np.ones(wall.shape[1])])
            room = Room(SimpleNamespace(world=lambda **_: world),
                        SimpleNamespace(load_floor=lambda: ({'nx': 0}, None)),
                        {'start': np.array([1, 0, 2]), 'end': np.array([5, 0, 2])})
            a, b = np.array([1, 2]), np.array([5, 2])
            self.assertFalse(room.visible(a, b, .3))
            path = room.route(a, b, .45)
            if closed:
                self.assertIsNone(path)
            else:
                self.assertGreater(len(path), 2)
                for p, q in zip(path, path[1:]):
                    self.assertTrue(room.visible(p, q, .3))


if __name__ == '__main__':
    unittest.main()
