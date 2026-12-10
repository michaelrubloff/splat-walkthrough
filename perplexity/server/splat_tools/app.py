from functools import wraps
import inspect
import importlib
import importlib.util
import json
from pathlib import Path
import time

from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.types import CallToolResult, TextContent

from . import config, jobs, maintenance, runlog, workspace
from .morphlab_menu import match_name
from .result import result


GROUPS = {}
ENTRIES = {"walk-director": "walk", "sound-stage": "sound", "place-shifter": "fx", "splat-doctor": "doctor"}
NAVIGATION = {"how_to", "job_status", "start_project", "list_projects", "open_project"}
IN_PROJECT = {"how_to", "job_status", "lesson", "look", "open_project", "update_engine", "start_project"}


def _orientation_field(fields, name):
    keys = [key for key in fields if match_name(key, (name,))]
    if not keys:
        return fields
    if len(keys) > 1:
        raise ValueError(f"Supply {name} only once.")
    fields = fields.copy()
    value = fields.pop(keys[0])
    named = match_name(value, ("true", "false"))
    fields[name] = named == "true" if named else value
    return fields


class EntryServer(MCPServer):
    """Advertise the selected skill and shared tools appropriate to the current step."""

    def menu(self):
        try:
            stored = Path(config.load()["workspace"]) / "entry.json"
            return json.loads(stored.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}

    async def list_tools(self):
        menu = self.menu()
        group = ENTRIES.get(menu.get("entry"))
        allowed = set(IN_PROJECT if menu.get("in_project") else NAVIGATION)
        if group and workspace.current():
            allowed.add("update_engine")
        if menu.get("in_project"):
            allowed.update(name for name, lane in GROUPS.items() if lane == "review")
        allowed.update(name for name, lane in GROUPS.items() if lane in (group, "test"))
        if group == "fx":
            allowed.update(("walk_moments", "render_master"))
        return [t for t in await super().list_tools() if t.name in allowed]

    async def call_tool(self, name, arguments, context=None):
        try:
            if name == "survey_scan":
                arguments = _orientation_field(arguments, "upside_down")
            elif name == "add_doorway" and isinstance(arguments.get("portal"), dict):
                arguments = {**arguments, "portal": _orientation_field(arguments["portal"], "to_upside_down")}
        except ValueError as exc:
            answer = result(False, str(exc), f"Correct the request and call {name} again.")
            return CallToolResult(content=[TextContent(type="text", text=answer)])
        try:
            reply = await super().call_tool(name, arguments, context)
        except ToolError as exc:
            cause = exc.__cause__
            fields = [str(item["loc"][-1]) for item in cause.errors() if item["loc"]] if hasattr(cause, "errors") else []
            reason = "Check the arguments" + (": " + ", ".join(fields) if fields else "") + "."
            answer = result(False, reason, f"Correct the request and call {name} again.")
            try:
                runlog.write(workspace.current(), name, arguments, answer, 0)
            except config.ConfigurationError:
                answer = result(False, "Tool paths are unavailable.", config.SETUP)
            return CallToolResult(content=[TextContent(type="text", text=answer)])
        if name not in ("how_to", "open_project", "job_status") or not reply.content:
            return reply
        answer = json.loads(reply.content[0].text)
        if not answer.get("ok"):
            return reply
        previous = self.menu()
        menu = previous.copy()
        if name == "how_to" and arguments.get("entry") != previous.get("entry"):
            menu.update(entry=arguments["entry"], in_project=False)
        elif name == "open_project":
            menu["in_project"] = bool(arguments.get("name"))
        elif name == "job_status" and "(start_project) is done." in answer["summary"]:
            menu["in_project"] = True
        if menu != previous:
            config.write_json(Path(config.load()["workspace"]) / "entry.json", menu)
            if context:
                await context.notify_tools_changed()
                await context.request_context.session.send_tool_list_changed()
        return reply


server = EntryServer("splat-tools")


def tool(group, *, engine=False, scans=False):
    def register(fn):
        @wraps(fn)
        def wrapped(*args, **kwargs):
            start = time.monotonic()
            try:
                config.load()
            except config.ConfigurationError as exc:
                return result(False, str(exc), config.SETUP)
            warnings = []
            try:
                if engine:
                    with workspace.pin_current() as project:
                        if project and scans:
                            warnings = maintenance.relink_scans(project)
                        outdated = maintenance.engine_warning(project, warnings) if project else None
                        if outdated:
                            maintenance.remember_refusal(project, fn.__name__)
                            answer = result(False, outdated["name"], maintenance.UPDATE, [outdated])
                        else:
                            answer = fn(*args, **kwargs)
                else:
                    answer = fn(*args, **kwargs)
            except maintenance.MissingScan as exc:
                answer = result(False, str(exc), exc.next, exc.checks)
            except jobs.Busy as exc:
                answer = result(False, f"Job {exc.running_id} is already running.",
                                f"Call job_status with {exc.running_id}.", job_id=exc.running_id)
            except Exception as exc:
                answer = result(False, str(exc) or type(exc).__name__, f"Correct the request and call {fn.__name__} again.")
            try:
                if warnings:
                    report = json.loads(answer)
                    report["checks"] = warnings + report["checks"]
                    answer = result(**report)
                project = workspace.current()
                text = answer if isinstance(answer, str) else answer[0].text
                runlog.write(project, fn.__name__, dict(inspect.signature(fn).bind(*args, **kwargs).arguments),
                             text, time.monotonic() - start)
            except (OSError, ValueError) as exc:
                return result(False, f"Could not record the tool call: {exc}", "Check workspace access and call the tool again.")
            return answer
        server.tool(structured_output=False)(wrapped)
        GROUPS[fn.__name__] = group
        return wrapped
    return register


def main():
    from . import tools_shared  # register the public tools
    for group in ("walk", "doctor", "sound", "fx", "review"):
        name = f"splat_tools.tools_{group}"
        if importlib.util.find_spec(name):
            importlib.import_module(name)
    server.run("stdio")
