"""Many short clips from one surveyed scan: approve a camera move once per scan and shape, then queue looks on it.
Read factory/README.md first. Everything it makes is in a private folder (SPLAT_FACTORY, else a `factory:` line in the
skill's projects.local.md, else ~/splat-factory), on the scan's drive.

Only the owner lists a scan, approves a shot or asks for the queue to start. --owner-said takes the owner's own words.
"""
import argparse
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import store
from store import FactoryError
import clips
import jobs
import launch
import presets
import runner
import safe
import scans
import shots


def arguments():
    parser = argparse.ArgumentParser(prog="factory.py", description=__doc__, allow_abbrev=False,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    top = parser.add_subparsers(dest="command", required=True)
    p = top.add_parser("presets", help="sizes, lengths and the parts of the frame the app covers")
    p.add_argument("id", nargs="?")
    p = top.add_parser("safe", help="draw the covered parts on a copy of a still")
    p.add_argument("preset")
    p.add_argument("still")
    p.add_argument("--out", required=True)

    group = top.add_parser("scans", help="the scans that may be posted").add_subparsers(dest="action", required=True)
    p = group.add_parser("allow")
    p.add_argument("project", type=Path)
    p.add_argument("--id", required=True)
    p.add_argument("--name", required=True)
    p.add_argument("--owner-said", required=True)
    group.add_parser("list")
    group.add_parser("remove").add_argument("id")

    group = top.add_parser("shot", help="approved camera moves").add_subparsers(dest="action", required=True)
    p = group.add_parser("add")
    p.add_argument("project", type=Path)
    p.add_argument("--scan", required=True)
    p.add_argument("--id", required=True)
    p.add_argument("--beat", type=float, required=True, help="seconds: when a look arrives")
    p.add_argument("--cover", type=float, required=True, help="seconds: the frame for the cover")
    p.add_argument("--people", choices=("clear", "allowed"), required=True,
                   help="clear: nobody frozen in the scan is close to the lens; allowed: the owner said they may appear")
    p.add_argument("--people-through-effects", choices=("clear", "unchecked"), default="unchecked",
                   help="clear: nobody is in view, so a look may take the place apart")
    p = group.add_parser("approve")
    p.add_argument("shot", metavar="scan/shot/shape")
    p.add_argument("--owner-said", required=True)
    group.add_parser("list")

    p = top.add_parser("make", help="write a clip recipe")
    p.add_argument("--template", required=True)
    p.add_argument("--shot", required=True, metavar="SCAN/SHOT")
    p.add_argument("--look", action="append", default=[], metavar="ID-OR-FILE")
    p.add_argument("--preset", action="append", required=True)
    p.add_argument("--id", required=True)

    group = top.add_parser("queue", help="render clips one after another").add_subparsers(dest="action", required=True)
    p = group.add_parser("add")
    p.add_argument("clip")
    p.add_argument("--dry-run", action="store_true")
    group.add_parser("start")
    group.add_parser("stop")
    group.add_parser("status").add_argument("--json", action="store_true")
    for name in ("cancel", "retry"):
        group.add_parser(name).add_argument("job")
    return parser


def status(home, as_json):
    beat = launch.read_beat(home)
    working = bool(beat and beat["alive"])
    rows = []
    for folder, job, problem in jobs.load(home):
        if job:
            rows.append(job | {"status": runner.shown_status(folder, job, working), "estimateSeconds": runner.estimate(home, job)})
        else:
            rows.append({"id": folder.name, "status": "unreadable", "error": problem})
    if as_json:
        print(json.dumps({"runner": beat, "jobs": rows}, indent=1))
        return
    if not beat:
        print("The queue has not been started.")
    elif beat["alive"]:
        print(f"Runner {beat['pid']}: {beat['state']}" + (f" on {beat['job']}" if beat["job"] else ""))
    else:
        print("No runner. " + (f"The last one ended: {store.quoted(beat['message'], 300)}" if beat["message"] else "The last one was cut off."))
    for row in rows:
        more = ""
        if row.get("output") and row["status"] == "done":
            more = f"{row['renderSeconds']:g} s, {jobs.folder_of(home) / row['id'] / row['output']}"
        elif row["status"] in ("queued", "running"):
            seconds = row["estimateSeconds"]
            more = f"about {seconds // 60} min {seconds % 60} s" if seconds is not None else "no estimate yet"
        elif row.get("error"):
            more = store.quoted(row["error"].strip().splitlines()[-1], 300)
        print(f"{row['id']}: {row['status']}" + (f", {more}" if more else ""))


def main(argv=None):
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", line_buffering=True, errors="backslashreplace")
    a = arguments().parse_args(argv)
    if a.command == "presets":
        print("\n".join(presets.describe(p) for p in ([presets.get(a.id)] if a.id else presets.PRESETS.values())))
        return
    if a.command == "safe":
        print(safe.draw(a.preset, a.still, a.out))
        return
    home = store.home()
    command = (a.command, getattr(a, "action", None))
    if command == ("scans", "allow"):
        entry = scans.allow(home, a.project, a.id, a.name, a.owner_said)
        print(f"{a.id} may be posted: {', '.join(f['name'] for f in entry['files'])}")
    elif command == ("scans", "list"):
        for scan in scans.read_list(home):
            print(f"{scan['id']}: {scan['name']}, {len(scan['files'])} file(s), listed {scan['on']}")
    elif command == ("scans", "remove"):
        scans.remove(home, a.id)
        print(f"{a.id} is off the list. Its queued jobs will be refused")
    elif command == ("shot", "add"):
        folder, shot = shots.add(home, a.project, a.scan, a.id, a.beat, a.cover, a.people, a.people_through_effects)
        print(f"{a.scan}/{a.id}/{folder.name}: {shot['seconds']:g} s, waiting for the owner's approval")
    elif command == ("shot", "approve"):
        shots.approve(home, a.shot, a.owner_said)
        print(f"{a.shot} is approved")
    elif command == ("shot", "list"):
        for folder in shots.listing(home):
            shot = shots.read_shot(folder)
            state = f"approved {shot['approved']['on']}" if shot["approved"] else "waiting for approval"
            print(f"{shot['scan']}/{shot['id']}/{folder.name}: {shot['seconds']:g} s, beat {shot['beat']:g} s, {state}")
    elif command == ("make", None):
        recipe, notes = clips.make(home, a.id, a.template, a.shot, a.look, a.preset)
        for line in notes:
            print(line)
        print(f"clip {a.id}: {max(1, len(recipe['looks'])) * len(recipe['presets'])} job(s) when queued")
    elif command == ("queue", "add"):
        added = jobs.add(home, a.clip, a.dry_run)
        for job, lines in added:
            print(f"{'would add' if a.dry_run else 'added'} {job}")
            for line in lines:
                print(f"  {line}")
        print(f"{len(added)} job(s)")
    elif command == ("queue", "start"):
        print(f"the queue is working in process {launch.start(home)}. This terminal can be closed")
    elif command == ("queue", "stop"):
        beat = launch.read_beat(home)
        if not beat or not beat["alive"]:
            raise FactoryError("no runner is working")
        runner.mark(home / "queue", "stop")
        print("the queue stops after the job it is on")
    elif command == ("queue", "status"):
        status(home, a.json)
    else:
        runner.ask(home, a.job, a.action)
        print(f"{a.job}: {a.action} is asked for" + ("" if a.action == "cancel" else ". Run queue start to render it"))


if __name__ == "__main__":
    try:
        main()
    except FactoryError as exc:
        sys.exit(f"factory: {exc}")
    except OSError as exc:
        sys.exit(f"factory: {exc}")
