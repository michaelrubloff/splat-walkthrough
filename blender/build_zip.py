"""Make a local extension ZIP with only the add-on and its license notices."""
import argparse
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parent
FILES = ("blender_manifest.toml", "__init__.py", "exchange.py", "scene.py")


def build(path):
    paths = [ROOT / "splat_walkthrough_link" / name for name in FILES]
    paths.extend([ROOT.parent / "LICENSE", ROOT.parent / "NOTICE"])
    contents = [(p.name, p.read_bytes()) for p in paths]
    with ZipFile(path, "x", compression=ZIP_DEFLATED) as archive:
        for name, data in contents:
            archive.writestr(name, data)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="new .zip file")
    destination = parser.parse_args().output
    if destination.suffix.lower() != ".zip":
        parser.error("Choose a new .zip file.")
    try:
        build(destination)
    except OSError as err:
        parser.error(str(err))
    print(destination)
