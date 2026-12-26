"""The optional environment, private cameras and worker protocol without GPU or network."""
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
TOOLS = ROOT / "core/tools"


class Isolated(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()  # a CI temp folder can be a short or linked name; the store refuses those
        self.env = dict(os.environ, SPLAT_CACHE=str(self.root / "cache"), SPLAT_ENGINES=str(self.root / "store"),
                        SPLAT_SEGMENT_WORKER=str(ROOT / "tools/tests/fake_segment_worker.py"))

    def script(self, code):
        setup = f"""
import sys, json, os, shutil, subprocess
from pathlib import Path
from unittest.mock import patch
tools = Path({str(TOOLS)!r})
sys.path.insert(0, str(tools))
import objects_model as m
store = Path(os.environ["SPLAT_ENGINES"])
target = store / "segment-1"
"""
        result = subprocess.run([sys.executable, "-I", "-B", "-c", setup+code], cwd=self.root,
                                env=self.env, capture_output=True, text=True, timeout=25)
        self.assertEqual(result.returncode, 0, result.stderr+result.stdout)
        return result.stdout


class Environment(Isolated):
    def test_preview_no_side_effects(self):
        out = self.script("""
with patch.object(m, 'gpu', return_value=(16000, 15000)), patch.object(m, 'download') as download:
    m.main(['install'])
    assert not store.exists() and not download.called
""")
        for text in ["--accept", "Apache", "training", "huggingface.co", "pytorch.org", "pypi.org", "pythonhosted"]:
            self.assertIn(text, out)
        self.assertLessEqual(len(out.splitlines()), 30)

    def test_machine_table(self):
        self.script("""
for answer, expected in [('', 'NVIDIA'), ('6000, 5900', '8 GB'), ('10000, 9000', True),
                         ('16000, 13500', False), ('16000, 1000', 'MiB')]:
    fake = subprocess.CompletedProcess([], 0, answer, '')
    with patch('sys.platform','linux'), patch('shutil.which', return_value='fake-smi'), patch('subprocess.run', return_value=fake):
        try:
            assert m.require_gpu() is expected
        except ValueError as e:
            assert expected in str(e) and ('propose' in str(e) or 'MiB' in str(e))
with patch('sys.platform','darwin'):
    assert m.gpu() is None
""")

    def test_hash_size_redirect_and_headers(self):
        self.script("""
import io, hashlib
url = 'https://huggingface.co/test'
for bad in ['https://hf.co.example.org/x','http://hf.co/x','https://user@pypi.org/x','https://other.org']:
    try:
        m.Redirect().redirect_request(None,None,302,'',{},bad)
    except ValueError:
        continue
    assert False
for body in (b'bad', b'long', b'ok!'):
    path = Path('weight')
    with patch('urllib.request.build_opener') as builder:
        client = builder.return_value
        client.open.return_value = io.BytesIO(body)
        try:
            m.download(dict(url=url,bytes=3,sha256=hashlib.sha256(b'ok!').hexdigest()),path)
            assert path.read_bytes() == b'ok!'
        except ValueError:
            assert body != b'ok!' and not path.exists()
        assert not client.addheaders
        assert not target.exists()
""")

    @unittest.skipUnless(sys.version_info[:2] == (3, 12) and platform.machine().lower() in ("amd64", "x86_64"),
                         "the pinned install requires Python 3.12 on x86-64")
    def test_disk_lock_interrupt_and_retry(self):
        self.script("""
with patch.object(m,'gpu',return_value=(16000,15000)), patch.object(m,'provision') as build:
    with patch('shutil.disk_usage') as space:
        space.return_value.free = 0
        try:
            m.main(['install','--accept'])
        except ValueError as e:
            assert 'space' in str(e)
        assert not build.called
    with m.lock(target):
        try:
            m.main(['install','--accept'])
        except ValueError:
            pass
        assert not build.called
    build.side_effect = KeyboardInterrupt
    try:
        m.main(['install','--accept'])
    except KeyboardInterrupt:
        pass
    assert (target/'.splat-segment').exists() and not (target/'.complete').exists()
    build.side_effect = None
    m.main(['install','--accept'])
    assert (target/'.complete').exists()
    m.main(['status'])
    m.main(['remove'])
    assert target.exists()
    m.main(['remove','--apply'])
    assert not target.exists()
""")

    def test_remove_unowned_or_linked(self):
        self.script("""
target.mkdir(parents=True)
try:
    m.main(['remove','--apply'])
except ValueError:
    pass
assert target.exists()
outside = Path('safe')
outside.write_text('untouched')
(target/'.splat-segment').touch()
try:
    (target/'linked').symlink_to(outside.resolve())
except OSError:
    os.link(outside, target/'linked')
try:
    m.main(['remove','--apply'])
except ValueError:
    pass
assert outside.read_text() == 'untouched'
""")

    def test_import_boundary(self):
        self.script("""
import ast
for folder in [tools.parent, tools.parents[1]/'tools', tools.parents[1]/'adapters']:
    for path in folder.rglob('*.py'):
        if set(path.parts) & {'node_modules', '.venv', 'out'}:
            continue
        tree = ast.parse(path.read_text(encoding='utf-8-sig'))
        for node in ast.walk(tree):
            if not isinstance(node,(ast.Import,ast.ImportFrom)):
                continue
            names = [a.name for a in node.names] if isinstance(node,ast.Import) else [node.module or '']
            if {'torch','transformers','numba'} & {n.split('.')[0] for n in names}:
                assert path == tools/'segment/worker.py' and node.col_offset > 0
""")


class Cameras(Isolated):
    def test_survey_and_at(self):
        self.script("""
room = dict(C=[1,2], A=[0,1], N=[-1,0])
survey = [dict(x=x,z=0,h=1.6,place=1) for x in range(7)] + [dict(x=100,z=0,h=1)]
views = m.plan(1, room, [], survey, ['3,-2,2'])
assert len(views)==48 and views[0]['yaw']==90 and views[8]['pitch']==8
assert views[8]['x']==6 and views[-1]['place']==1 and views[-1]['h']==2
assert (views[-1]['x'],views[-1]['z'])==(3,5)
assert m.room_views(views,room)[-1]['eye']==[3,-2,2]
try:
    m.plan(1, room, [], survey, ['3,1','4,2'])
except ValueError:
    pass
else:
    assert False
""")

    def test_walk_by_distance(self):
        self.script("""
room = dict(C=[0,0], A=[1,0], N=[0,1])
views = m.plan(0, room, [[0,1,0],[1,1,0],[1,1,0],[8,1,0]], [], [])
assert [v['x'] for v in views[::8]] == [0,2,4,6,8]
assert all(v['h']==1 and v['hfov']==84 for v in views)
assert views[8]['yaw']==20 and views[16]['pitch']==0
""")

    def test_adapter_fallback_and_private_views(self):
        self.script("""
root = Path.cwd()
(root/'src/generated').mkdir(parents=True)
(root/'tools/out').mkdir(parents=True)
files = [root/p for p in ['src/generated/survey.json','tools/out/survey-review.json','tools/out/survey_views.json']]
for f in files:
    f.write_bytes(b'[]')
for engine in ['hyperframes','playcanvas','remotion']:
    (root/'package.json').write_text(json.dumps({'dependencies':{engine:'1'}}))
    assert m.drawing(root,'auto')=='cpu'
src = root/'src/Survey.tsx'
src.write_text('type SurveyProps = {}')
assert m.drawing(root,'auto')=='cpu'
for name in ['Survey.tsx','Composition.tsx']:
    shutil.copyfile(tools.parents[1]/'adapters/remotion/src'/name,root/'src'/name)
assert m.drawing(root,'auto')=='renderer' and m.drawing(root,'cpu')=='cpu'
folder = root/'tools/out/objects/model'
folder.mkdir(parents=True)
with patch.object(m,'render') as render:
    m.pictures(root,folder,[dict(x=3)],'renderer')
    assert render.called and json.loads((folder/'views.json').read_bytes())==[dict(x=3)]
assert all(f.read_bytes()==b'[]' for f in files)
""")


class Worker(Isolated):
    def test_labels_and_runs(self):
        self.script("""
sys.path.insert(0,str(tools/'segment'))
import worker as w, numpy as np
from objects_lift import bitmap
words = ['street sign','sign','bench']
assert w.label('street sign',words)=='street sign'
assert w.label('unlisted',words) is None
for bad in ['../sign', 'sign'+chr(10), 'a'*500, 2, None]:
    assert w.label(bad,words) is None
mask = np.array([[1,0,1,1],[1,1,0,1]],bool)
np.testing.assert_array_equal(bitmap(w.runs(mask),mask.shape),mask)
assert not set(sys.modules) & {'torch','transformers','numba'}
""")

    def test_job_limits(self):
        self.script("""
sys.path.insert(0,str(tools/'segment'))
import worker as w
v = dict(eye=[1,2,3],yaw=90,pitch=0,hfov=84)
job = dict(mode='run',low=False,weights=str(target/'weights'),draw='cpu',place=0,
           views=[v],prompts=[['bench','street sign']])
w.check(job)
for change in [dict(low=1),dict(place=True),dict(views=[v]*49),dict(views=[dict(v,hfov=0)]),
               dict(views=[dict(v,eye=[0,0,float('nan')])]),dict(draw='../'),dict(prompts=[['../x']]),
               dict(prompts=[['x']*5]),dict(prompts=[['a'*41]]),dict(prompts=[['x']]*200)]:
    try:
        w.check(dict(job,**change))
    except ValueError:
        continue
    assert False,change
""")


class Boundaries(Isolated):
    def test_untrusted_outputs(self):
        self.script("""
import numpy as np
folder = Path.cwd()
np.savez(folder/'masks.npz', runs=np.array([[0,12]],'<i4'))
record = dict(view=0,start=0,count=1,label='bench',score=.9)
for wrong in [dict(view=False),dict(view=1),dict(start=-1),dict(count=2),dict(score=float('nan')),
              dict(score='1'),dict(score=2),dict(count=True)]:
    (folder/'masks.json').write_bytes(json.dumps([dict(record,**wrong)]).encode())
    try:
        m.read_masks(folder,[['bench']],1)
    except ValueError:
        continue
    assert False,wrong
np.save(folder/'front-00.npy',np.zeros((2,3),'f4'))
try:
    m.depth(folder,0)
except ValueError:
    pass
else:
    assert False
""")

    def test_verified_staging_and_offline_pip(self):
        self.script("""
import io, zipfile, hashlib
def pin(name,body):
    return dict(file=name,url='https://pypi.org/'+name,sha256=hashlib.sha256(body).hexdigest(),bytes=len(body))
wheel = io.BytesIO()
with zipfile.ZipFile(wheel,'w') as f:
    f.writestr('transformers.dist-info/licenses/LICENSE',b'Apache')
model = dict(files=[pin('README.md', b'page'),pin('model.safetensors',b'weights')],folder='weights/test')
wheelpin = pin('transformers.whl',wheel.getvalue())
parts = Path('parts').absolute()
parts.mkdir()
target.mkdir(parents=True)
with patch.object(m,'PINS',dict(models=[model])), patch.object(m,'wheels',return_value={'transformers':wheelpin}), \\
     patch('urllib.request.build_opener') as builder, patch.object(m,'launch') as launch:
    builder.return_value.open.side_effect = [io.BytesIO(body) for body in [b'page',b'weights',wheel.getvalue()]]
    m.provision(target,parts,False)
    assert (target/'licenses/transformers-LICENSE').read_bytes()==b'Apache'
    assert (target/'licenses/test.md').is_file()
    assert (target/'weights/test/model.safetensors').is_file()
    venv,pip,test=launch.call_args_list
    assert venv.args[0][-1]==target/'venv'
    assert all(option in pip.args[0] for option in ['--no-deps','--no-index','--require-hashes','--only-binary'])
    assert test.args[0][0]==sys.executable and json.loads((parts/'job.json').read_bytes())['mode']=='test'
""")

    def test_worker_only_touches_fresh_outputs(self):
        self.script("""
folder = Path('model')
folder.mkdir()
outside = Path('original')
outside.write_bytes(b'preserve')
os.link(outside,folder/'job.json')
try:
    m.worker(target,folder,dict(mode='test',low=False))
except ValueError:
    pass
assert outside.read_bytes()==b'preserve'
""")


class Checks(Isolated):
    def test_batch_words(self):
        self.script("""
from unittest.mock import Mock
o = Mock()
o.new_entry.return_value = dict(id='safe')
for words in [['../x'], ['x']*101, ['x'*41], ['sign'+chr(10)], [1], 'x']:
    try:
        m.model_job(o,{},0,{},dict(m=1,name='bench',words=words),{1:dict(kind='thing')})
    except ValueError:
        continue
    assert False,words
""")

    def test_folded_walk(self):
        self.script("""
from unittest.mock import Mock
scene = Mock()
scene.ROOT = Path.cwd()
scene.DEFS = [{},{}]
scene.film.return_value = dict(perFrame=[dict(place=0),dict(place=1)])
scene.to_place.side_effect = lambda k,p: __import__('numpy').array(p)-[3,1,0]
folder = Path('tools/out')
folder.mkdir(parents=True)
(folder/'timeline.json').write_bytes(json.dumps(dict(perFrame=[dict(x=0,y=0,z=0),dict(x=4,y=2,z=3)])).encode())
assert m.walk(scene,1)==[[1,1,3]]
""")

    def test_word_limits_and_pins(self):
        self.script("""
prompts,groups = m.vocabulary(None)
assert len(prompts)==16 and all(len(p)==4 for p in prompts)
assert any('sign' in group and 'banner' in group for group in groups)
for bad in ['x'*41, ','.join(['x']*101), 'sign'+chr(10), 'x.y']:
    try:
        m.vocabulary(bad)
    except ValueError:
        continue
    assert False,bad
for key in ['win_amd64','linux_x86_64']:
    for p in m.PINS['packages']:
        if key in p['wheels']:
            pin = p['wheels'][key]
            assert m.host(pin['url']) and len(pin['sha256']) == 64 and pin['bytes']>0
""")


class FixPass(Isolated):
    installed = """
import hashlib
target.mkdir(parents=True)
(target/m.MARKER).touch()
(target/'.complete').touch()
exe = m.interpreter(target)
exe.parent.mkdir(parents=True)
exe.write_bytes(b'python')
weight = target/'weights/test/model.safetensors'
weight.parent.mkdir(parents=True)
weight.write_bytes(b'good')
pin = dict(file=weight.name,bytes=4,sha256=hashlib.sha256(b'good').hexdigest(),url='https://huggingface.co/a')
m.PINS = dict(m.PINS, models=[dict(m.PINS['models'][0],folder='weights/test',files=[pin])])
"""

    def test_run_locks_store(self):
        self.script(self.installed + """
from unittest.mock import MagicMock
o = MagicMock()
scene = MagicMock()
scene.place_index.return_value = 0
o.ROOT = Path.cwd()
def check_lock(*args):
    try:
        m.status(target,True,True)
    except ValueError as e:
        assert 'busy' in str(e)
        raise StopIteration
    raise AssertionError('removed during run')
with patch.dict(sys.modules,objects=o,scene=scene), patch.object(m,'plan',return_value=[]), \\
     patch.object(m,'walk',return_value=[]), patch.object(m,'worker',side_effect=check_lock):
    try:
        m.main(['run'])
    except StopIteration:
        pass
    else:
        assert False
assert m.ready(target)
""")

    def test_interrupted_remove(self):
        self.script(self.installed + """
def fail(*args, **kwargs):
    assert not (target/'.complete').exists()
    assert (target/m.MARKER).is_file()
    raise PermissionError('busy DLL')
with patch('shutil.rmtree',side_effect=fail):
    try:
        m.status(target,True,True)
    except PermissionError:
        pass
    else:
        assert False
assert not m.ready(target)
with patch.object(m,'gpu',return_value=(16000,15000)),patch.object(m,'provision',side_effect=KeyboardInterrupt), \\
     patch.object(m.platform,'machine',return_value='AMD64'),patch.object(m.shutil,'disk_usage') as disk:
    disk.return_value.free = 20*m.GB
    m.PINS['python'] = f'{sys.version_info.major}.{sys.version_info.minor}'
    try:
        m.install(target,True)
    except KeyboardInterrupt:
        pass
    else:
        assert False
assert not exe.exists() and not m.ready(target)
""")

    def test_incomplete_payload(self):
        self.script(self.installed + """
assert m.ready(target)
exe.unlink()
assert not m.ready(target)
exe.write_bytes(b'python')
weight.unlink()
assert not m.ready(target)
""")

    def test_content_verification_and_cache(self):
        self.script(self.installed + """
with patch('hashlib.file_digest',wraps=hashlib.file_digest) as verify:
    assert m.ready(target) and m.ready(target)
    assert verify.call_count == 1
    stamp=weight.stat().st_mtime_ns
    weight.write_bytes(b'evil')
    os.utime(weight,ns=(stamp,stamp+2_000_000_000))
    assert not m.ready(target) and verify.call_count==2
    assert weight.read_bytes()==b'evil'
    weight.write_bytes(b'shorter?')
    assert not m.ready(target)
""")

    def test_sweep_exact_parts_only(self):
        self.script("""
store.mkdir()
part=store/'segment-1.part-ab12_345'
part.mkdir()
(part/'wheel').touch()
others = [store/name for name in ['segment-1.part-ab12_345.bak','segment-2.part-ab12_345',
                                  'segment-1.part-abc','segment-1.part-ABCDEFGH']]
for path in others:
    path.mkdir()
m.status(target,True,False)
assert part.exists()
with m.lock(target):
    try:
        m.status(target,True,True)
    except ValueError:
        pass
    assert part.exists()
m.status(target,True,True)
assert not part.exists() and all(p.exists() for p in others)
""")

    def test_reported_card_sizes(self):
        out = self.script("""
for total, low in [(7900,True),(8188,True),(11999,True),(12000,False),(12282,False)]:
    with patch.object(m,'gpu',return_value=(total,total)):
        assert m.require_gpu() is low
with patch.object(m,'gpu',return_value=(7899,7600)):
    try:
        m.require_gpu()
    except ValueError as e:
        assert '7899' in str(e)
    else:
        assert False
""")
        self.assertIn("8188", out)
        self.assertIn("12282", out)

    def test_worker_deadline_and_progress(self):
        self.script("""
import io
assert m.worker_timeout(48)>m.worker_timeout(1)>=600
script = "import time; print('detect 2',flush=True); time.sleep(8)"
with patch('sys.stderr',new_callable=io.StringIO) as progress, \\
     patch.object(m.scanin,'_stop_tree',wraps=m.scanin._stop_tree) as stop:
    try:
        m.launch([sys.executable,'-I','-c',script], Path('worker.log'),timeout=2,views=4)
    except ValueError as e:
        assert 'timed out' in str(e) and 'detect' in str(e) and 'view 2' in str(e),str(e)
    else:
        assert False
    assert 'view 2' in progress.getvalue()
    assert stop.called and stop.call_args.args[0].poll() is not None
""")

    def test_real_self_test_evidence(self):
        self.script("""
sys.path.insert(0,str(tools/'segment'))
import worker as w, numpy as np
from unittest.mock import Mock
folder = Path.cwd()
front=np.full((w.HEIGHT,w.WIDTH),2.,np.float32)
image=np.full((*front.shape,3),.75,np.float32)
with patch.object(w,'perspective',return_value=(image,front)) as project:
    expected=w.test_picture(folder,Mock())
    project.assert_called_once()
assert expected.dtype == bool and expected.any()
for masks, good in [([],False),([np.zeros_like(expected)],False),([~expected],False),
                    ([np.ones_like(expected)],False),([expected],True)]:
    records = []
    pairs = np.empty((0,2),'<i4')
    for mask in masks:
        pairs=w.runs(mask)
        records.append(dict(start=0,count=len(pairs),view=0,label='box',score=.9))
    (folder/'masks.json').write_bytes(json.dumps(records).encode())
    np.savez(folder/'masks.npz',runs=pairs)
    try:
        w.check_test_masks(folder,expected)
    except ValueError as e:
        assert not good and 'mask' in str(e)
    else:
        assert good
""")

    def test_no_fixed_box_substitution(self):
        self.script("""
sys.path.insert(0,str(tools/'segment'))
import worker as w, numpy as np
from unittest.mock import MagicMock
job=dict(mode='test',low=False,weights=str(target/'weights'))
for found in [[[]], [[([300.,150.,910.,650.],.8,'box')]]]:
    with patch.dict(sys.modules,torch=MagicMock()), patch.object(w,'find',return_value=found), \\
         patch.object(w,'outline') as outline:
        try:
            w.infer(job,Path.cwd(),8)
        except ValueError as e:
            assert 'detect' in str(e) and not found[0]
            assert not outline.called
        else:
            assert found[0] and outline.call_args.args[2] == found
""")

    def test_timeout_is_local(self):
        self.script("""
sys.path.insert(0,str(tools.parents[1]/'tools/tests'))
import test_objects_lift as tests
case = tests.Lift('test_range')
assert tests.CASE_TIMEOUT >= 60
with patch('subprocess.run',side_effect=subprocess.TimeoutExpired('test',1)):
    outcome = case.run()
assert len(outcome.failures)==1 and not outcome.errors
""")

    def test_non_native_install_skip(self):
        self.script("""
import runpy
from types import SimpleNamespace
with patch('platform.machine',return_value='arm64'):
    cls=runpy.run_path(str(tools.parents[1]/'tools/tests/test_objects_model.py'))['Environment']
    assert getattr(cls.test_disk_lock_interrupt_and_retry,'__unittest_skip__',False)
""")


    @unittest.skipUnless((ROOT/"review/node_modules/typescript").is_dir() and shutil.which("node"),
                         "requires the review project's local TypeScript and Node")
    def test_registered_compositions(self):
        # Execute the TSX registration with stand-ins for the JSX runtime and imported components.
        # The expected values are from the pre-model adapter, independent of the working tree.
        script = r"""
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('./review/node_modules/typescript');
const sizes = {'1080p':[1920,1080], '4K':[3840,2160], '6K':[5760,3240], '8K':[7680,4320],
               meter:[320,180], preview:[640,360]};
const modules = {
  remotion:{Composition:'Composition'}, './Walkthrough':{Walkthrough:'Walkthrough'},
  './motion':{DURATION_IN_FRAMES:900,FPS:30,SHAPE:'landscape'},
  './shape':{shapeSize:(shape,key)=>{assert.equal(shape,'landscape'); return sizes[key]}},
  './Brand':{Brand:'Brand',BRAND_FRAMES:72},
  './Survey':{Survey:'Survey',SURVEY:[]},
};
const React = {createElement(type,props,...children) {
  if (type===React.Fragment) return children;
  assert.equal(type,'Composition');
  return props;
}};
const source = fs.readFileSync('adapters/remotion/src/Composition.tsx','utf8');
const js = ts.transpileModule(source,{fileName:'Composition.tsx',compilerOptions:{
  module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React,target:ts.ScriptTarget.ES2022}}).outputText;
const out={};
new Function('exports','require','React',js)(out,key=>modules[key],React);
const expected = [
  ...['','4K','6K','8K'].map(suffix=>['Walkthrough'+suffix,'Walkthrough',900,
      ...sizes[suffix||'1080p'],{mode:'final',withAudio:true}]),
  ['Meter','Walkthrough',900,320,180,{mode:'meter',withAudio:false,debug:{noFx:true}}],
  ['Preview','Walkthrough',900,640,360,{mode:'meter',withAudio:false}],
  ...['','4K','6K','8K'].map(suffix=>['Brand'+suffix,'Brand',72,...sizes[suffix||'1080p']]),
];
for (const count of [0,7]) {
  modules['./Survey'].SURVEY = Array(count).fill({});
  const list = out.MyComposition();
  const registration = list.map(({calculateMetadata,...rest})=>{
    if (calculateMetadata) {
      assert.equal(rest.id,'Survey');
      assert.deepEqual(calculateMetadata({props:rest.defaultProps}),{});
      assert.deepEqual(calculateMetadata({props:{views:[{},{}]}}),{durationInFrames:2,width:1440,height:810});
    }
    return rest;
  });
  const before = [...expected,['Survey','Survey',Math.max(1,count),960,540,{}]];
  assert.deepEqual(registration,before.map(([id,component,durationInFrames,width,height,defaultProps])=>({
    id,component,durationInFrames,width,height,fps:30,...(defaultProps ? {defaultProps} : {})
  })));
}
"""
        result = subprocess.run(["node", "-e", script], cwd=ROOT, env=self.env,
                                timeout=30, text=True, capture_output=True)
        self.assertEqual(result.returncode, 0, result.stderr)


    @unittest.skipUnless((ROOT/"review/node_modules/typescript").is_dir() and shutil.which("node"),
                         "requires the review project's local TypeScript and Node")
    def test_default_survey_camera(self):
        # Stop at camera construction. No engine, canvas or renderer is created.
        script = r"""
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('./review/node_modules/typescript');
const source = fs.readFileSync('adapters/remotion/src/Survey.tsx','utf8');
const js = ts.transpileModule(source,{fileName:'Survey.tsx',compilerOptions:{
  module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React,target:ts.ScriptTarget.ES2022}}).outputText;
const views = [{x:3,z:4,h:1.5,yaw:0,pitch:0,hfov:84},{x:8,z:1,h:2,yaw:90,pitch:0,hfov:72}];
let effect, camera, error;
const React = {createElement(){},useState:fn=>[fn()],useRef:()=>({}),useLayoutEffect:fn=>{effect=fn}};
const modules = {
  react:React,
  three:{PerspectiveCamera:class {
    constructor(fov,aspect) { camera = this; Object.assign(this,{fov,aspect}); }
    position={set:(...p)=>this.position=p};
    quaternion={copy:q=>this.quaternion=q};
    updateMatrixWorld(){}
  }},
  remotion:{useCurrentFrame:()=>1,useVideoConfig:()=>({width:960,height:540}),
            delayRender:()=>0,continueRender(){},cancelRender:e=>{error=e}},
  './motion':{FLOOR_Y:3,quatFromYPR:(...angles)=>angles}, './places':{FAR:100},
  './Walkthrough':{engineFor:async()=>({renderer:{setRenderTarget(){}}})},
  './phone':{drawPlace:async()=>{}}, './generated/survey.json':{default:views},
};
const out={};
new Function('exports','require','React',js)(out,key=>modules[key],React);
out.Survey({});
effect();
setImmediate(()=>{
  if(error) throw error;
  assert.deepEqual(camera.position,[8,5,1]);
  assert.deepEqual(camera.quaternion,[Math.PI/2,0,0]);
  assert.equal(camera.aspect,960/540);
  assert.ok(Math.abs(camera.fov-2*Math.atan(Math.tan(Math.PI/5)*540/960)*180/Math.PI)<1e-9);
});
"""
        result = subprocess.run(["node", "-e", script], cwd=ROOT, env=self.env,
                                timeout=30, text=True, capture_output=True)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_install_rejects_failed_self_test(self):
        self.script("""
from unittest.mock import MagicMock
def fail(target, part, low):
    script=part/'fake.py'
    script.write_text("raise SystemExit('Self-test failed. No mask covered the synthetic box')")
    with patch.dict(os.environ,SPLAT_SEGMENT_WORKER=str(script)):
        m.worker(target,part,dict(mode='test',low=low))
m.PINS['python'] = f'{sys.version_info.major}.{sys.version_info.minor}'
with patch.object(m,'gpu',return_value=(16000,15000)),patch.object(m,'provision',side_effect=fail), \\
     patch.object(m.platform,'machine',return_value='AMD64'),patch.object(m.shutil,'disk_usage') as disk:
    disk.return_value.free = 20*m.GB
    try:
        m.install(target,True)
    except ValueError as e:
        assert 'Self-test failed' in str(e) and 'mask' in str(e)
    else:
        assert False
assert (target/m.MARKER).exists() and not (target/'.complete').exists()
""")

    def test_progress_during_parallel_draw(self):
        self.script("""
import io
script="print('draw 0'); print('draw 1'); print('done 1'); print('bad data'); print('draw 400')"
with patch('sys.stderr',new_callable=io.StringIO) as progress:
    m.launch([sys.executable,'-I','-c',script], Path('worker.log'),timeout=4,views=2)
    assert 'draw view 0,1' in progress.getvalue()
    assert 'bad data' not in progress.getvalue() and '400' not in progress.getvalue()
""")

    def test_recheck_before_worker_launch(self):
        self.script(self.installed + """
del os.environ['SPLAT_SEGMENT_WORKER']
assert m.ready(target)
stamp = weight.stat().st_mtime_ns
weight.write_bytes(b'evil')
os.utime(weight,ns=(stamp,stamp+2_000_000_000))
with patch.object(m,'launch') as launch:
    for job in [dict(mode='test',low=False),dict(mode='run',low=False,views=[{}])]:
        try:
            m.worker(target,Path.cwd(),job)
        except ValueError as e:
            assert 'changed' in str(e)
        else:
            assert False
    assert not launch.called
""")


class Live(Isolated):
    def test_lock_before_gpu_probe(self):
        self.script("""
del os.environ['SPLAT_SEGMENT_WORKER']
target.mkdir(parents=True)
with m.lock(m.worker_slot(target)), patch.object(m,'gpu',side_effect=AssertionError('GPU probe')):
    try:
        m.run(target,None)
    except ValueError as e:
        assert 'busy' in str(e)
    else:
        assert False
""")

    def test_renderer_requires_explicit_choice(self):
        text = self.script("""
root = Path.cwd()
(root/'src').mkdir()
for name in ('Survey.tsx','Composition.tsx'):
    shutil.copyfile(tools.parents[1]/'adapters/remotion/src'/name,root/'src'/name)
def draw(target, args):
    m.pictures(root,root,[dict(x=3)],m.drawing(root,args.draw))
with patch.object(m,'run',side_effect=draw), patch.object(m,'render') as render:
    m.main(['run','--draw','auto'])
    assert not render.called
    m.main(['run','--draw','renderer'])
    render.assert_called_once()
""")
        self.assertIn("network", text)

    def test_parent_pipe_and_worker_lock(self):
        self.script("""
import time
script = f'''import sys, time
from pathlib import Path
sys.path.insert(0, {str(tools)!r})
from segment import worker
def wait(*args):
    Path('working').touch()
    time.sleep(15)
worker.execute = wait
worker.main(Path('job.json'))
'''
target.mkdir(parents=True)
Path('job.json').write_bytes(json.dumps(dict(mode='test', weights=str(target/'weights'), low=False)).encode())
with subprocess.Popen([sys.executable, '-I', '-c', script], stdin=subprocess.PIPE) as child:
    try:
        child.stdin.write(b'1')
        child.stdin.flush()
        until = time.monotonic()+8
        while not Path('working').exists():
            assert child.poll() is None and time.monotonic()<until
            time.sleep(.05)
        with patch.object(m,'run_locked') as start, patch.object(m,'discard') as remove:
            for call in (lambda: m.run(target,None), lambda: m.status(target,True,True)):
                try:
                    call()
                except ValueError as exc:
                    assert 'busy' in str(exc)
                else:
                    assert False, 'live worker ignored'
            assert not start.called and not remove.called
        child.stdin.close()
        assert child.wait(timeout=5) != 0
        with patch.object(m,'run_locked') as start:
            m.run(target,None)
            start.assert_called_once()
    finally:
        if child.poll() is None:
            child.kill()
        child.wait(timeout=3)
""")

    def test_supervised_launch(self):
        self.script("""
script = "import sys; print('worker ready',flush=True); assert sys.stdin.buffer.read(1)==b'1'"
m.launch([sys.executable,'-I','-c',script],Path('worker.log'),timeout=4,views=1)
""")

    def test_abrupt_worker_failure(self):
        self.script("""
try:
    m.launch([sys.executable,'-I','-c',"print('detect 3'); raise SystemExit(7)"],
             Path('worker.log'),timeout=5,views=4)
except ValueError as e:
    assert all(word in str(e) for word in ('worker failed','7','detect view 3')), str(e)
else:
    assert False
""")

    def test_download_progress(self):
        self.script("""
import io
data = b'abcdef'
pin = dict(url='https://hf.co/file?private',bytes=len(data),sha256=m.hashlib.sha256(data).hexdigest())
with patch.object(m.urllib.request,'build_opener') as opener, patch.object(m,'BUFFER',2), \\
     patch('sys.stderr',new_callable=io.StringIO) as output:
    opener.return_value.open.return_value = io.BytesIO(data)
    m.download(pin,Path('weights'))
    text = output.getvalue()
    assert 'hf.co' in text and 'private' not in text and '2/6' in text and '6/6' in text, text
""")

    def test_summary_truncation(self):
        text = self.script("""
c = dict(m=1,suggested='gate',views=4,listed=[],overlaps=[],partial=[])
m.summary([c]*53,[dict(n=i,size=[],partial=[]) for i in range(10)])
""")
        self.assertIn("37 omitted", text)
        self.assertIn("model.json", text)
        self.assertLessEqual(len(text.splitlines()), 27)

    def test_package_check_local_core(self):
        self.script("""
sys.path.remove(str(tools))
while str(tools) in sys.path:
    sys.path.remove(str(tools))
sys.modules.pop('scanin',None)
sys.path.insert(0,str(tools.parents[1]/'tools'))
import check_env as check
check.SKILL = Path.cwd()
Path('tools').mkdir()
Path('core/tools').mkdir(parents=True)
Path('core/tools/scanin.py').write_text('raise AssertionError()')
Path('tools/demolib').mkdir()
Path('tools/demolib/__init__.py').write_text('raise AssertionError()')
Path('tools/new_scan.py').write_text('import scanin, demolib, missing_demo_package')
for project in (None, Path('other')):
    check.results.clear()
    check.check_packages(False,project)
    assert len(check.results)==1 and 'missing_demo_package' in check.results[0]['what'], check.results
""")
