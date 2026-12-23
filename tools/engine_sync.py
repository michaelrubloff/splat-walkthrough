"""Update the engine files in an existing scan project."""
import argparse
from functools import lru_cache
import json
import os
import re
import shutil
import sys
import tempfile
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS))
from project_files import PACKAGE_NAMES, SCENE_FILES, starter_entries, with_package_name


ROOT = TOOLS.parent
ENGINES = {"remotion", "hyperframes", "playcanvas"}
KEEP_IF_PRESENT = {"src/gfxItems.ts", "src/place.json"}


def project_adapter(project, package):
    guide = project / "ENGINE.md"
    heading = ""
    if guide.is_file():
        with guide.open(encoding="utf-8-sig") as stream:
            heading = stream.readline().strip().lower()
    documented = heading.removeprefix("# engine: ") if heading.startswith("# engine: ") else ""
    declared = package.get("dependencies", {})
    if not isinstance(declared, dict):
        raise ValueError("Expected a dependencies object in package.json to identify the adapter")
    dependencies = ENGINES.intersection(declared)
    if documented in ENGINES:
        if dependencies and documented not in dependencies:
            raise ValueError("ENGINE.md and package.json identify different adapters")
        return documented
    if len(dependencies) == 1:
        return dependencies.pop()
    raise ValueError("Cannot identify the adapter from ENGINE.md or package.json")


def read_package(path):
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_bytes())
    except ValueError as exc:
        raise ValueError(f"Cannot read {path.name}: {exc}") from exc
    if not isinstance(data, dict):
        raise ValueError(f"Expected an object in {path.name}")
    return data


def replace_file(source, target, content):
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as stream:
        temporary = Path(stream.name)
    try:
        temporary.write_bytes(content)
        shutil.copystat(source, temporary)
        os.replace(temporary, target)
    finally:
        temporary.unlink(missing_ok=True)


def graphics_upgrade_hint(path):
    source = path.read_text(encoding="utf-8-sig", errors="replace")
    text = re.sub(r"/\*[\s\S]*?\*/|//[^\n]*", "", source)
    gfx = re.search(r"\bexport\s+const\s+GFX\b[^=]*=\s*\{", text)
    if not gfx:
        return
    sentinel = "// gfx-add: new entries go above this line"
    if not any(line.strip() == sentinel for line in source.splitlines()):
        print(f"Add this line inside items: [ in src/gfxItems.ts:\n    {sentinel}\nthen rerun")
    fields = {"project": "PKG.name", "theme": "(SCENE as { theme?: string }).theme", "place": "readPlace(PLACE)"}
    missing = [f"{key}: {value}," for key, value in fields.items()
               if not re.search(rf"(?:^|,)\s*['\"]?{key}['\"]?\s*[:,}}]", text[gfx.end():])]
    if missing:
        print("Kept src/gfxItems.ts. For project seeds, scene themes and the place sheet, copy the matching imports")
        print("from the starter's core/src/gfxItems.ts and add these fields to GFX:")
        print("\n".join("  " + field for field in missing))


def stamp(path):
    stat = path.stat()
    return stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns, stat.st_ino


def contents(source, name):
    data = source.read_bytes()
    return with_package_name(data, source.name, name) if name else data


@lru_cache(maxsize=4096)
def matches(source, target, name, source_stamp, target_stamp):
    # Most tool calls revisit identical files. Invalidate on changes to either side.
    if not name and source_stamp[0] != target_stamp[0]:
        return False
    return target.read_bytes() == contents(source, name)


def differences(project):
    if not project.is_dir():
        raise ValueError("The project folder does not exist")
    package = read_package(project / "package.json")
    adapter = project_adapter(project, package)
    name = package.get("name")
    if not name:
        name = read_package(project / "package-lock.json").get("name")
    if not name and re.fullmatch(r"[a-z0-9][a-z0-9._-]*", project.name.lower()):
        name = project.name.lower()

    sources = {}
    for root in (ROOT / "core", ROOT / "adapters" / adapter):
        for relative in starter_entries(root):
            source = root / relative
            if source.is_file() and (relative.as_posix() not in SCENE_FILES or relative.as_posix() in KEEP_IF_PRESENT):
                sources[relative] = source

    for relative, source in sorted(sources.items()):
        target = project / relative
        if target.resolve() != target:
            raise ValueError(f"Cannot sync through a link at {relative.as_posix()}")
        if relative.as_posix() in KEEP_IF_PRESENT and target.is_file():
            continue
        package_name = name if relative.as_posix() in PACKAGE_NAMES else None
        if target.is_file() and matches(source, target, package_name, stamp(source), stamp(target)):
            continue
        yield relative.as_posix(), source, package_name


def changed_files(project):
    """Return the paths a sync would change, without writing or printing."""
    return [relative for relative, _, _ in differences(project)]


def sync(project, dry_run, *, changes=None):
    changed = []
    kept_graphics = (project / "src/gfxItems.ts").is_file()
    if changes is None:
        changes = differences(project)
    for relative, source, name in changes:
        if not dry_run:
            replace_file(source, project / relative, contents(source, name))
        changed.append(relative)
        print(relative)

    action = "would change" if dry_run else "changed"
    print(f"{len(changed)} file{'s' if len(changed) != 1 else ''} {action}.")
    if kept_graphics:
        graphics_upgrade_hint(project / "src/gfxItems.ts")
    # what an engine install is made from (tools/deps.py KEY_FILES and vendor/): any of them changing asks for another
    engine_files = {"package.json", "package-lock.json", ".puppeteerrc.cjs", ".npmrc"}
    if any(name in engine_files or name.startswith("vendor/") for name in changed):
        install = f'python -I {(TOOLS / "deps.py").as_posix()} install "{project}"'
        print(f"After syncing, run: {install}" if dry_run else f"Now run: {install}")
        print("  (it links the shared install that matches the new package files; in a project that keeps its own "
              "packages, run npm install instead)")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project", type=Path)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    try:
        sync(args.project.resolve(), args.dry_run)
    except (OSError, ValueError) as exc:
        parser.exit(2, f"engine_sync: {exc}\n")


if __name__ == "__main__":
    main()
