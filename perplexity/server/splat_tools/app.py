from functools import wraps
import inspect
from pathlib import Path
import time

from mcp.server.mcpserver import MCPServer

from . import config, runlog
from .result import result


server = MCPServer("splat-tools")


def tool(group):
    def register(fn):
        @wraps(fn)
        def wrapped(*args, **kwargs):
            start = time.monotonic()
            try:
                cfg = config.load()
            except config.ConfigurationError as exc:
                return result(False, str(exc), config.SETUP)
            try:
                answer = fn(*args, **kwargs)
            except Exception as exc:
                answer = result(False, str(exc) or type(exc).__name__, f"Correct the request and call {fn.__name__} again.")
            try:
                root = Path(cfg["workspace"])
                current = root / "current.txt"
                project = root / current.read_text(encoding="utf-8").strip() if current.is_file() else None
                text = answer if isinstance(answer, str) else answer[0].text
                runlog.write(project, fn.__name__, dict(inspect.signature(fn).bind(*args, **kwargs).arguments),
                             text, time.monotonic() - start)
            except (OSError, ValueError) as exc:
                return result(False, f"Could not record the tool call: {exc}", "Check workspace access and call the tool again.")
            return answer
        server.tool(structured_output=False)(wrapped)
        return wrapped
    return register


def main():
    from . import tools_shared  # register the public tools
    server.run("stdio")
