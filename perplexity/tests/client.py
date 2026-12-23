"""Exercise the installed SDK over stdio. Each call opens a fresh MCP session."""
import asyncio
from contextlib import asynccontextmanager, ExitStack
import json
import os
from pathlib import Path
import sys

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from anyio.from_thread import start_blocking_portal


SERVER = Path(__file__).resolve().parents[1] / "server"


class Client:
    def __init__(self, config=None, test_tools=False):
        args = ["-m", "splat_tools"]
        if config:
            args = ["-I", str(Path(__file__).with_name("fixture_server.py")), str(config)]
            if test_tools:
                args.append("test-tools")
        # MCP inherits only a small allowlist. Keep subprocesses in the test's stores too.
        env = {k: os.environ[k] for k in ("SPLAT_ENGINES", "SPLAT_CACHE", "npm_config_offline") if k in os.environ}
        self.params = StdioServerParameters(command=sys.executable, args=args, cwd=str(SERVER), env=env)

    @asynccontextmanager
    async def session(self):
        async with stdio_client(self.params) as (reader, writer):
            async with ClientSession(reader, writer) as session:
                await session.initialize()
                yield session

    def __enter__(self):
        self.stack = ExitStack()
        self.portal = self.stack.enter_context(start_blocking_portal())
        self.active = self.stack.enter_context(self.portal.wrap_async_context_manager(self.session()))
        return self

    def __exit__(self, *exc):
        try:
            return self.stack.__exit__(*exc)
        finally:
            self.active = None

    async def request(self, name, args):
        async with self.session() as session:
            if name is None:
                return [t.name for t in (await session.list_tools()).tools]
            return (await session.call_tool(name, args)).content

    def names(self):
        if getattr(self, "active", None):
            return [t.name for t in self.portal.call(self.active.list_tools).tools]
        return asyncio.run(self.request(None, {}))

    def content(self, tool, **args):
        if getattr(self, "active", None):
            return self.portal.call(self.active.call_tool, tool, args).content
        return asyncio.run(self.request(tool, args))

    def call(self, tool, **args):
        return json.loads(self.content(tool, **args)[0].text)


def call(tool, **args):
    return Client().call(tool, **args)
