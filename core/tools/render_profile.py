"""Opt-in wall-clock stage accounting for render wrappers; no changes to render options or pixels."""
import atexit
import json
import time
from contextlib import contextmanager
from pathlib import Path


class RenderProfile:
    def __init__(self, path, engine, *, protected=()):
        self.path = Path(path) if path else None
        self.engine = engine
        self.started = time.perf_counter()
        self.stages = {}
        self.success = False
        if self.path:
            pending = self.path.with_suffix(self.path.suffix + ".tmp")
            if {self.path.resolve(), pending.resolve()}.intersection(Path(p).resolve() for p in protected):
                raise ValueError("--profile must be separate from the render output, track and log")
            atexit.register(self.write)

    @contextmanager
    def stage(self, name):
        start = time.perf_counter()
        try:
            yield
        finally:
            self.stages[name] = self.stages.get(name, 0) + time.perf_counter() - start

    def write(self):
        if not self.path:
            return
        data = {"engine": self.engine, "success": self.success,
                "wall_seconds": time.perf_counter() - self.started, "stages_seconds": self.stages,
                "note": "Stages are wall-clock boundaries. Render includes browser startup, capture and encoding; page timings are separate, not additive."}
        self.path.parent.mkdir(parents=True, exist_ok=True)
        pending = self.path.with_suffix(self.path.suffix + ".tmp")
        pending.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
        pending.replace(self.path)
