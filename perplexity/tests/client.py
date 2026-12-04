"""Exercise the installed SDK over stdio. Each call opens a fresh MCP session."""
import asyncio
import json
from pathlib import Path
import sys

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client


SERVER = Path(__file__).resolve().parents[1] / "server"


class Client:
    def __init__(self, config=None, test_tools=False):
        args = ["-m", "splat_tools"]
        if config:
            args = ["-I", str(Path(__file__).with_name("fixture_server.py")), str(config)]
            if test_tools:
                args.append("test-tools")
        self.params = StdioServerParameters(command=sys.executable, args=args, cwd=str(SERVER))

    async def request(self, name, args):
        async with stdio_client(self.params) as (reader, writer):
            async with ClientSession(reader, writer) as session:
                await session.initialize()
                if name is None:
                    return [t.name for t in (await session.list_tools()).tools]
                return (await session.call_tool(name, args)).content

    def names(self):
        return asyncio.run(self.request(None, {}))

    def content(self, name, **args):
        return asyncio.run(self.request(name, args))

    def call(self, name, **args):
        return json.loads(self.content(name, **args)[0].text)


def call(tool, **args):
    return Client().call(tool, **args)
