"""Rebuild the four one-page briefs with Python-Markdown and a local Chromium browser."""
import argparse
import html
from pathlib import Path
import shutil
import subprocess
import tempfile

import markdown


ENTRIES = {"walk-director": "Walk Director", "place-shifter": "Place Shifter",
           "sound-stage": "Sound Stage", "splat-doctor": "Splat Doctor"}
REPO = "github.com/michaelrubloff/splat-walkthrough"

STYLE = """
@page { size: Letter; margin: 0; }
* { box-sizing: border-box; }
body { margin: 0; color: #18292d; font: 9.9pt/1.4 Arial, sans-serif; }
main { position: relative; height: 11in; padding: 0.38in 0.6in 0; }
header { display: flex; justify-content: space-between; align-items: baseline; padding-bottom: 6pt;
         border-bottom: 2pt solid #126862; font-size: 7.4pt; letter-spacing: 0.05em; color: #126862;
         white-space: nowrap; }
header .family span { margin-left: 8pt; color: #7d9a97; letter-spacing: 0; }
header .family span.here { color: #126862; font-weight: bold; }
h1 { margin: 10pt 0 2pt; font: bold 29pt/1 Georgia, serif; letter-spacing: -0.8pt; }
p.lede { margin: 0 0 8pt; font: italic 12.8pt/1.28 Georgia, serif; color: #126862; }
div.strip { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6pt; }
figure { margin: 0; }
figure img { display: block; width: 100%; aspect-ratio: 16 / 9; object-fit: cover; border-radius: 3pt; }
figcaption { margin-top: 3pt; font-size: 7.9pt; line-height: 1.3; color: #3e5559; }
figcaption b { color: #126862; }
div.card { aspect-ratio: 16 / 9; border-radius: 3pt; background: #163e43; color: #f2f7f6;
           padding: 8pt 10pt; font-size: 8.2pt; line-height: 1.35; }
div.card b { display: block; margin-bottom: 3pt; font-size: 7.4pt; letter-spacing: 0.08em; color: #9fd6cf; }
p.result { margin: 8pt 0 0; padding: 5pt 9pt; background: #e4f0ee; border-left: 3pt solid #126862;
           font-size: 9.2pt; line-height: 1.33; }
h2 { font-size: 10.8pt; color: #126862; margin: 8pt 0 1pt; }
p { margin: 0 0 3pt; }
table { width: 100%; border-collapse: collapse; margin: 5pt 0 1pt; font-size: 8.3pt; }
th, td { text-align: left; border: 1px solid #b4c7c5; padding: 2pt 6pt; }
th { color: #163e43; background: #e4f0ee; }
footer { position: absolute; left: 0.6in; right: 0.6in; bottom: 0.3in; padding-top: 4pt;
         border-top: 1px solid #b4c7c5; font-size: 7.2pt; color: #4d6467; }
"""

WALK_STYLE = """
.walk-review { display: grid; grid-template-columns: 93pt 93pt 1fr; gap: 6pt; }
.review-window { grid-column: 1 / -1; display: grid; grid-template-columns: minmax(0, 1fr) 284px; gap: 6pt; }
/* Show the last 200 pixels of the timeline beside its 84-pixel label column.
   Both come from rows 544 through 773 of the original 1600 x 900 still. */
.timeline { height: 230px; overflow: hidden; border-radius: 3pt;
            background: url("brief-review.jpg") right -544px / 1600px 900px no-repeat;
            -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.timeline::before { content: ""; display: block; width: 84px; height: 100%;
                    background: inherit; background-position-x: left; }
.review-note { align-self: center; margin-left: 4pt; font-size: 9.6pt; line-height: 1.25; }
.review-note p { color: #126862; }
.review-note i { margin-left: 4pt; font: italic 12pt Georgia, serif; }
h1 { margin-top: 6pt; }
p.lede { margin-bottom: 6pt; }
p.result { margin-top: 6pt; padding: 4pt 9pt; }
h2 { margin-top: 5pt; line-height: 1.2; }
h2 + p { font-size: 9.6pt; line-height: 1.25; }
table { margin-top: 4pt; line-height: 1.25; }
th, td { padding: 1pt 6pt; }
"""


def page(entry, folder):
    text = (folder / "brief.md").read_text(encoding="utf-8")
    title = html.escape(text.splitlines()[0].removeprefix("# "))
    family = "".join(f'<span class="here">{name}</span>' if key == entry else f"<span>{name}</span>"
                     for key, name in ENTRIES.items())
    link = f"{REPO}/tree/perplexity/perplexity/entries/{entry}"
    style = STYLE + WALK_STYLE if entry == "walk-director" else STYLE
    # The base makes the brief's pictures resolve from its own folder.
    return (f'<!DOCTYPE html><html lang="en"><meta charset="utf-8"><base href="{folder.as_uri()}/">'
            f'<title>{title}</title><style>{style}</style><main><header>'
            f'<b>SPLAT WALKTHROUGH · AN AI VIDEO DIRECTOR FOR SPLAT SCANS</b>'
            f'<span class="family">{family}</span></header>{markdown.markdown(text, extensions=["tables"])}'
            f'<footer>Code and install steps: {link} · Apache 2.0 · Runs in Perplexity Portable Computer, '
            f'Local mode · #DellProPrecision #DellTech #NVIDIA</footer></main></html>')


def build(browser):
    entries = Path(__file__).resolve().parent
    for entry in ENTRIES:
        folder = entries / entry
        with tempfile.TemporaryDirectory() as scratch:
            work = Path(scratch)
            sheet = work / "brief.html"
            sheet.write_text(page(entry, folder), encoding="utf-8")
            pdf = work / "brief.pdf"
            subprocess.run([browser, "--headless", "--disable-gpu", "--no-pdf-header-footer",
                            "--allow-file-access-from-files", f"--user-data-dir={work / 'profile'}",
                            f"--print-to-pdf={pdf}", sheet.as_uri()], check=True, timeout=90)
            shutil.copyfile(pdf, folder / "brief.pdf")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--browser", required=True, help="Absolute path to Chrome or Chromium")
    build(parser.parse_args().browser)
