"""Rebuild the four one-page briefs with Python-Markdown and a local Chromium browser."""
import argparse
import html
from pathlib import Path
import shutil
import subprocess
import tempfile

import markdown


STYLE = """
@page { size: Letter; margin: 0; }
* { box-sizing: border-box; }
body { margin: 0; color: #192e33; font: 12.3pt/1.48 Arial, sans-serif; }
main { margin: 0.62in 0.79in 0; }
header { padding-bottom: 8pt; border-bottom: 2pt solid #126862; color: #126862;
         font-weight: bold; font-size: 10pt; letter-spacing: 0.05em; }
h1 { margin: 19pt 0 16pt; font: bold 40pt/1.02 Georgia, serif; letter-spacing: -1pt; }
h2 { font-size: 14pt; color: #126862; margin: 17pt 0 3pt; }
p { margin: 0 0 6pt; }
table { width: 100%; border-collapse: collapse; margin: 13pt 0; font-size: 10pt; }
th, td { text-align: left; border: 1px solid #b4c7c5; padding: 7pt 8pt; }
th { color: #163e43; background: #e4f0ee; }
"""


def build(browser):
    entries = Path(__file__).resolve().parent
    for path in sorted(entries.glob("*/brief.md")):
        body = markdown.markdown(path.read_text(encoding="utf-8"), extensions=["tables"])
        title = html.escape(path.read_text(encoding="utf-8").splitlines()[0].removeprefix("# "))
        with tempfile.TemporaryDirectory() as scratch:
            folder = Path(scratch)
            page = folder / "brief.html"
            page.write_text(f'<!DOCTYPE html><html lang="en"><meta charset="utf-8"><title>{title}</title>'
                            f'<style>{STYLE}</style><main><header>PERPLEXITY PORTABLE COMPUTER</header>'
                            f'{body}</main></html>', encoding="utf-8")
            pdf = folder / "brief.pdf"
            subprocess.run([browser, "--headless", "--disable-gpu", "--no-pdf-header-footer",
                            f"--user-data-dir={folder / 'profile'}", f"--print-to-pdf={pdf}", page.as_uri()],
                           check=True, timeout=90)
            shutil.copyfile(pdf, path.with_suffix(".pdf"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--browser", required=True, help="Absolute path to Chrome or Chromium")
    build(parser.parse_args().browser)
