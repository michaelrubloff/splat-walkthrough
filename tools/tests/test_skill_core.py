"""SKILL.md is the short core every session loads: it stays small, keeps every gate and rule, and sends each stage
to its page. These tests fail when the core grows back, a gate or rule leaves it, a heading other files name
disappears, or a stage page drifts from the core's gate lines."""

import itertools
import re
import subprocess
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
SKILL = ROOT / "SKILL.md"
CORE_LIMIT = 13500

STAGE_PAGES = {
    0: "stages/0-setup.md",
    1: "stages/1-survey.md",
    2: "stages/2-walk.md",
    3: "stages/3-sound.md",
    4: "stages/4-delivery.md",
    5: "stages/5-fixes.md",
    6: "stages/6-retro.md",
}

# Each section of SKILL.md (found by the start of its heading) and the phrases it must keep: the gates, the rules and
# the pointers that every session needs. A phrase that moves to another section, or to a page only, fails the test.
SECTION_PHRASES = {
    "What to read when": [
        "**Do not read the lessons in full at the start.**",
        "| Before anything is sent to the user (every stage) | `lessons/review.md`. |",
    ],
    "Working habits": [
        "None of them removes a check, a review gate or a look at the picture.",
        "Two stills before a full render of an effect or a graphics shot",
        "text reads at full size (capitals of 18 px or more)",
        "physically grounded",
        "clearly intended",
        "write the project's `STATE.md` again",
    ],
    "Commands": ["**Which Python:**"],
    "Engines": ["`stages/0-setup.md`", "Don't cut between a PlayCanvas render and another engine's within one film"],
    "Stage 0:": [
        "On the first walkthrough prompt, open the interactive timeline once before survey",
        "Respect headless and no-browser requests",
        "Ask which shape the user wants if the brief leaves it open",
        "Ask which engine only if the user has named none",
        "Fix every preflight FAIL before the first render",
        "No earlier capture's walk, script, branding or look is a template",
    ],
    "Stage 1:": [
        "Nothing is sent at this stage unless you have a question for the user",
        "ask the user whether they may appear",
        "Fill in the README's \"Scene notes\" right after the survey",
    ],
    "Stage 2:": [
        "gate: the user approves the motion",
        "This is a low-cost draft for the route, the stops and the framing only",
        "until the user says go on",
        "Skip it only if the user has said not to wait",
        "Then send a 1080p render in final mode with no audio",
        "Lock the motion before any sound work",
    ],
    "Glide: one constant speed": ["`guide-glide.md`"],
    "The background": ["`guide-background.md`"],
    "Stage 3:": [
        "gate: the user approves the sound",
        "the user approves the text before any synthesis",
        "for the user to approve the sound",
    ],
    "Stage 4:": ["A FAIL is never delivered", "Always pass `--version`", "Files over 30 MiB stay on disk"],
    "Stage 5:": [
        "a new version `v<N+1>`",
        "a full-video diff against the last approved master",
        "delivered only after the user approves the fix",
        "Your own checks are never skipped",
    ],
    "Films of more than one place": ["`guide-portals.md`"],
    "Effects: a place turned into something else": ["`guide-effects.md`"],
    "Graphics inside the scan": [
        "after the walk is approved",
        "Every name and number shown comes from the user or a measurement",
        "`guide-graphics.md`",
    ],
    "The review window": ["never as commands to run", "replaces no render before a review gate"],
    "Stage 6:": [
        "When the user signs off",
        "`maintainer: yes`",
        "if it shows changes you did not make, stop and ask",
        "any change to the skill's shared code",
    ],
    "Rules that don't bend": [
        "You can't see or hear the video. Measure it and look at stills before anything is sent `[measure]`.",
        "Nothing below 1080p final mode is sent for approval. The only smaller thing the user sees is the route-check "
        "draft, labeled as one `[route-check]` `[review-1080]`.",
        "Never edit the original PLY. Write `*_clean.ply` and hard-link that instead `[ply-copy]`.",
        "Never regenerate a voice line the user has approved.",
        "API keys live only in User environment variables, never in files or memory.",
        "Every change after approval is a new version with its own master.",
        "Every effect is a pure function of the frame's time: frames render out of order `[pure-time]`.",
        "People frozen in a capture appear only if the user has said they may `[frozen-people]`.",
    ],
}

# The session-notes template, line for line (Working habits).
STATE_TEMPLATE = [
    "# <project>: where this project stands",
    "Updated: <date>, after: <what was just sent or approved>",
    "- Approved by the user: <motion v3, script, voice takes, sound v2 ...>",
    "- Pending (sent, waiting for notes): <file, what was asked>",
    "- Next step, exactly: <the command or the edit>",
    "- Standing decisions (people may appear? approved script and voice takes, never regenerated; branding):",
    "- Key files: <the files this stage edits; the timeline or master the next stage starts from>",
    "- Latest files (version, path, which checks passed):",
    "- Open questions for the user:",
]

SKILL_FILES = ("story.md", "lessons.md", "diagnose.md", "projects.md", "CHANGELOG.md", "CONTRIBUTING.md", "MAC.md",
               "review/README.md", "core/TOOLS.md", "adapters/README.md")

USER_FILES = ("lessons/my-lessons.md", "my-projects.md", "projects.local.md")  # each user's own; never shipped

REFERENCE = re.compile(r"SKILL\.md`?,?\s*\(?\s*(?:\"([^\"]+)\"|'([^']+)'|(Stage \d)|(Commands))")


def norm(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def skill_text() -> str:
    return SKILL.read_text(encoding="utf-8")


def headings(text: str) -> list[str]:
    return [line[3:].strip() for line in text.splitlines() if line.startswith("## ")]


def sections(text: str) -> dict[str, str]:
    """Heading (without '## ') -> the text under it, up to the next '## ' heading."""
    out: dict[str, str] = {}
    current = None
    for line in text.splitlines():
        if line.startswith("## "):
            current = line[3:].strip()
            out[current] = ""
        elif current is not None:
            out[current] += line + "\n"
    return out


def stage_section(text: str, n: int) -> str:
    for head, body in sections(text).items():
        if head.startswith(f"Stage {n}:"):
            return body
    raise AssertionError(f"SKILL.md has no '## Stage {n}:' heading")


def bullets(body: str) -> list[str]:
    """Top-level '- ' list items of a section, each with its indented continuation lines, whitespace normalized."""
    items: list[str] = []
    for line in body.splitlines():
        if line.startswith("- "):
            items.append(line[2:])
        elif items and line.startswith("  ") and line.strip():
            items[-1] += " " + line.strip()
    return [norm(item) for item in items]


def tracked_text_files() -> list[Path]:
    try:
        names = subprocess.run(["git", "-C", str(ROOT), "ls-files"], capture_output=True, text=True, check=True,
                               encoding="utf-8").stdout.splitlines()
    except (OSError, subprocess.CalledProcessError):
        names = [str(p.relative_to(ROOT)).replace("\\", "/") for p in ROOT.rglob("*") if p.is_file()]
    keep = []
    for name in names:
        if name.startswith("perplexity/") or "node_modules/" in name or name == "tools/tests/test_skill_core.py":
            continue
        if not name.endswith((".md", ".py", ".ts", ".mts", ".json", ".txt")):
            continue
        keep.append(ROOT / name)
    return keep


class SkillCoreTest(unittest.TestCase):
    def test_timeline_start_commands(self):
        """The assistant must be able to launch either kind of project from a normal desktop setup."""
        stage = (ROOT / STAGE_PAGES[0]).read_text(encoding="utf-8")
        self.assertRegex(stage, r'(?m)^    python -I .*tools/new_scan\.py.*--install --timeline$')
        self.assertIn('    node "<skill>/review/review.mts" timeline "<project>"', stage)
        for guide in ("INSTALL-mac.md", "INSTALL-windows.md"):
            with self.subTest(guide=guide):
                instructions = (ROOT / guide).read_text(encoding="utf-8")
                self.assertRegex(instructions, r'(?m)^(?:py -3\.12|python3\.12) .*setup\.py"? --review$')

    def test_core_size(self):
        size = len(skill_text())
        self.assertLessEqual(size, CORE_LIMIT, f"SKILL.md is {size} characters; the core's limit is {CORE_LIMIT}")

    def test_named_files_exist(self):
        missing = []
        for path in re.findall(r"`([^`\s]+)`", skill_text()):
            path = path.split("#", 1)[0]
            if "<" in path or "*" in path or path in USER_FILES:
                continue
            if path.startswith(("stages/", "guide-", "lessons/")) or path in SKILL_FILES:
                if not (ROOT / path).exists():
                    missing.append(path)
        self.assertEqual(missing, [], "SKILL.md names files that do not exist")

    def test_section_references_resolve(self):
        heads = headings(skill_text())
        broken = []
        for path in tracked_text_files():
            try:
                text = path.read_text(encoding="utf-8")
            except (UnicodeDecodeError, OSError):
                continue
            for match in REFERENCE.finditer(text):
                name = next(g for g in match.groups() if g)
                if not any(name in head for head in heads):
                    broken.append(f"{path.relative_to(ROOT)}: {name}")
        self.assertEqual(broken, [], "references to SKILL.md sections that have no heading")

    def test_each_stage_names_its_page(self):
        text = skill_text()
        for n, page in STAGE_PAGES.items():
            with self.subTest(stage=n):
                self.assertTrue(f"`{page}`" in stage_section(text, n), f"the Stage {n} section does not name `{page}`")
                self.assertTrue((ROOT / page).exists(), f"{page} does not exist")

    def test_pages_repeat_gates(self):
        text = skill_text()
        for n, page in STAGE_PAGES.items():
            with self.subTest(stage=n):
                path = ROOT / page
                self.assertTrue(path.exists(), f"{page} does not exist")
                page_text = norm(path.read_text(encoding="utf-8"))
                for item in bullets(stage_section(text, n)):
                    if f"`{page}`" in item:
                        continue
                    self.assertIn(item, page_text, f"{page} does not repeat the gate line: {item}")

    def test_sections_keep_their_gates_rules_and_pointers(self):
        text = skill_text()
        secs = sections(text)
        for head, phrases in SECTION_PHRASES.items():
            with self.subTest(section=head):
                found = [body for name, body in secs.items() if name.startswith(head)]
                self.assertEqual(len(found), 1, f"SKILL.md needs exactly one '## {head}...' heading")
                body = norm(found[0])
                heading = next(name for name in secs if name.startswith(head))
                missing = [ph for ph in phrases if norm(ph) not in body and norm(ph) not in norm(heading)]
                self.assertEqual(missing, [], f"'## {heading}' lost these")

    def test_diagnose_index_fits_its_pointer(self):
        """SKILL.md and stages/5-fixes.md send fix sessions to diagnose.md's first 30 lines for its index, then to the
        rows that hold the reviewer's words. The index, the names of the table's columns and the "Before anything
        else" block must fit in those lines. Each index entry must start a row of the table (or a procedure below it),
        and each row must start with an index entry."""
        text = (ROOT / "diagnose.md").read_text(encoding="utf-8")
        lines = text.splitlines()
        head = "\n".join(lines[:30])
        self.assertIn("## Index", head)
        self.assertIn("Before anything else", head)
        self.assertIn("first 30 lines", norm(stage_section(skill_text(), 5)))
        self.assertIn("first 30 lines", norm((ROOT / STAGE_PAGES[5]).read_text(encoding="utf-8")))
        top = next(i for i, line in enumerate(lines) if line.startswith("| ") and "| First test |" in line)
        columns = " | ".join(cell.strip() for cell in lines[top].strip("| ").split(" | ")).lower()
        self.assertTrue(columns in norm(head).lower(), f"the first 30 lines must name the columns: {columns}")
        rows = list(itertools.takewhile(lambda line: line.startswith("| "), lines[top + 2:]))
        starts = [row[2:].split(" | ")[0].lstrip('"').lower() for row in rows]
        below = [line.lstrip("# ").lower() for line in lines[top + 2 + len(rows):]]
        index = text[text.index("## Index"):text.index("Before anything else")]
        entries = [p.lower() for p in re.findall(r'"([^"|]+?)"(?=[,;|]| below| \|)', index)]
        self.assertTrue(rows and entries, "diagnose.md: no table rows or no index entries found")
        no_row = [e for e in entries if not any(s.startswith(e) for s in starts + below)]
        self.assertEqual(no_row, [], "diagnose.md index entries that start no row (nor a procedure below the table)")
        unnamed = [row[:60] for row, s in zip(rows, starts) if not any(s.startswith(e) for e in entries)]
        self.assertEqual(unnamed, [], "diagnose.md rows that start with no index entry")

    def test_state_template_is_kept_line_for_line(self):
        lines = [line.strip() for line in skill_text().splitlines()]
        missing = [line for line in STATE_TEMPLATE if line not in lines]
        self.assertEqual(missing, [], "the STATE.md template in Working habits changed")


if __name__ == "__main__":
    unittest.main()
