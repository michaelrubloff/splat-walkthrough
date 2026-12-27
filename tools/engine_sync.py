"""Update the engine files in an existing scan project."""
import argparse
import hashlib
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
# Only exact copies of releases shipped by the starter may be removed, even after an earlier sync
# has overwritten the old package files. Never infer ownership from a wildcard or a project's manifest.
RETIRED_VENDOR = {
    "vendor/radix/sparkjsdev-radix-0.0.1-f8a3c62.tgz": "8c20fae47f3248bc4e22db090f1de5ec58d0e153dcd528cdf720145c91ec3444",
}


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


def graphics_upgrade_hints(path):
    source = path.read_text(encoding="utf-8-sig", errors="replace")
    text = re.sub(r"/\*[\s\S]*?\*/|//[^\n]*", "", source)
    gfx = re.search(r"\bexport\s+const\s+GFX\b[^=]*=\s*\{", text)
    if not gfx:
        return
    sentinel = "// gfx-add: new entries go above this line"
    if not any(line.strip() == sentinel for line in source.splitlines()):
        yield f"Add this line inside items: [ in src/gfxItems.ts:\n    {sentinel}\nthen rerun"
    fields = {"project": "PKG.name", "theme": "(SCENE as { theme?: string }).theme", "place": "readPlace(PLACE)"}
    missing = [f"{key}: {value}," for key, value in fields.items()
               if not re.search(rf"(?:^|,)\s*['\"]?{key}['\"]?\s*[:,}}]", text[gfx.end():])]
    if missing:
        yield "Kept src/gfxItems.ts. For project seeds, scene themes and the place sheet, copy the matching imports"
        yield "from the starter's core/src/gfxItems.ts and add these fields to GFX:"
        yield from ("  " + field for field in missing)


DIGITS = r"\d(?:_?\d)*"
NUMBER = rf"[+-]?(?:{DIGITS}(?:\.(?:{DIGITS})?)?|\.{DIGITS})(?:[eE][+-]?{DIGITS})?".encode()
AF_SETTING = re.compile(
    rb"(?m)^[ \t]*(?:export\s+)?(?:const|let)\s+AF_MAX_M\b[ \t]*"
    rb"(?:(?::\s*number\s*)?=\s*(" + NUMBER + rb")[ \t]*;?[ \t]*|[^\r\n]*)(?:\r?\n|\Z)"
)


def focus_setting(source):
    # Mask comments without moving byte offsets. The match covers the original line,
    # with group 1 only when the entire initializer is a numeric literal.
    code = re.sub(rb"/\*[\s\S]*?\*/|//[^\r\n]*", lambda m: re.sub(rb"[^\r\n]", b" ", m[0]), source)
    return AF_SETTING.search(code)


def with_focus_range(content, target, grid):
    """Keep the project's range while updating the rest of motion.ts."""
    current = target.read_bytes() if target.is_file() else b""
    old = focus_setting(current)
    starter = focus_setting(content)
    if not starter or not starter[1]:
        raise ValueError("Cannot find AF_MAX_M in the starter's src/motion.ts.")
    if old and not old[1]:
        line = current[old.start():old.end()]
        if not line.endswith(b"\n"):
            line += b"\r\n" if starter[0].endswith(b"\r\n") else b"\n"
        print("Kept src/motion.ts AF_MAX_M expression verbatim. Check it against tools/depthgrid.py MAXD.")
        return content[:starter.start()] + line + content[starter.end():]
    value = old[1] if old else starter[1]
    if value != starter[1]:
        content = content[:starter.start(1)] + value + content[starter.end(1):]
        print(f"Kept src/motion.ts AF_MAX_M = {value.decode()}.")
    if grid.is_file():
        reach = re.search(rb"(?m)^MAXD\s*=\s*(" + NUMBER + rb")(?=[ \t]*(?:#|\r?$))", grid.read_bytes())
        if reach and float(reach[1]) != float(value):
            print(f"Warning: src/motion.ts AF_MAX_M = {value.decode()} and tools/depthgrid.py MAXD = "
                  f"{reach[1].decode()} disagree. Keep them equal.")
    return content


def sync(project, dry_run):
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

    # Plan the entire sync before replacing any files, including the project's edits
    # to keep and the checks on retired archives. Dry runs use the same plan.
    replacements = []
    hints = []
    for relative, source in sorted(sources.items()):
        target = project / relative
        if target.resolve() != target:
            raise ValueError(f"Cannot sync through a link at {relative.as_posix()}")
        present = target.is_file()
        if not present:
            if target.exists():
                raise ValueError(f"Expected a file at {relative.as_posix()}")
            parent = next(p for p in target.parents if p.exists())
            if not parent.is_dir():
                raise ValueError(f"Expected a directory at {parent.relative_to(project).as_posix()}")
        if relative.as_posix() in KEEP_IF_PRESENT and present:
            if relative.as_posix() == "src/gfxItems.ts":
                hints.extend(graphics_upgrade_hints(target))
            continue
        content = source.read_bytes()
        if relative.as_posix() in PACKAGE_NAMES and name:
            content = with_package_name(content, relative.name, name)
        if relative.as_posix() == "src/motion.ts":
            content = with_focus_range(content, target, project / "tools/depthgrid.py")
        if present and target.read_bytes() == content:
            continue
        replacements.append((relative, source, content))

    removals = []
    vendor_dirs = {p.parent for p in sources if p.parts[0] == "vendor"}
    for name, digest in RETIRED_VENDOR.items():
        relative = Path(name)
        if relative in sources or relative.parent not in vendor_dirs:
            continue
        target = project / relative
        if target.resolve() != target or not target.is_file():
            continue
        if hashlib.sha256(target.read_bytes()).hexdigest() != digest:
            continue
        removals.append(relative)

    changed = []
    for relative, source, content in replacements:
        if not dry_run:
            replace_file(source, project / relative, content)
        changed.append(relative.as_posix())
        print(changed[-1])
    for relative in removals:
        if not dry_run:
            (project / relative).unlink()
        changed.append(relative.as_posix())
        print(f"{'would remove' if dry_run else 'removed'} {changed[-1]}")

    action = "would change" if dry_run else "changed"
    print(f"{len(changed)} file{'s' if len(changed) != 1 else ''} {action}.")
    for hint in hints:
        print(hint)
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
