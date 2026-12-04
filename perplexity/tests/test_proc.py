import sys
from splat_tools import proc


def test_proc_timeout_is_reported(configured, tmp_path):
    r = proc.run([sys.executable, "-c", "import time; time.sleep(5)"], tmp_path, timeout_s=1)
    assert r.code != 0 and "timed out" in r.out


def test_argv_preserves_spaces_and_tail(configured, tmp_path):
    cmd = proc.python_cmd("-c", "import sys;print('a'*5000, sys.argv[1])", "a b")
    r = proc.run(cmd, tmp_path)
    assert r.code == 0 and len(r.out) <= 4000 and r.out.rstrip().endswith("a b")
