"""SKILL.md is the short core every session loads: it stays small, keeps every gate and rule, and sends each stage
to its page. These tests fail when the core grows back, a gate or rule leaves it, a heading other files name
disappears, or a stage page drifts from the core's gate lines."""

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

GATE_PHRASES = [
    "Fix every preflight FAIL before the first render",
    "No earlier capture's walk, script, branding or look is a template",
    "Nothing is sent at this stage unless you have a question for the user",
    "ask the user whether they may appear",
    "This is a low-cost draft for the route, the stops and the framing only",
    "gate: the user approves the motion",
    "Lock the motion before any sound work",
    "the user approves the text before any synthesis",
    "gate: the user approves the sound",
    "A FAIL is never delivered",
    "Always pass `--version`",
    "Files over 30 MiB stay on disk",
    "delivered only after the user approves the fix",
    "Your own checks are never skipped",
    "stop and ask",
    "never as commands to run",
    "Every name and number shown comes from the user or a measurement",
    "Don't cut between a PlayCanvas render and another engine's within one film",
    # "Rules that don't bend", as they were before the split
    "You can't see or hear the video. Measure it and look at stills before anything is sent `[measure]`.",
    "Nothing below 1080p final mode is sent for approval. The only smaller thing the user sees is the route-check "
    "draft, labeled as one `[route-check]` `[review-1080]`.",
    "Never edit the original PLY. Write `*_clean.ply` and hard-link that instead `[ply-copy]`.",
    "Never regenerate a voice line the user has approved.",
    "API keys live only in User environment variables, never in files or memory.",
    "Every change after approval is a new version with its own master.",
    "Every effect is a pure function of the frame's time: frames render out of order `[pure-time]`.",
    "People frozen in a capture appear only if the user has said they may `[frozen-people]`.",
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

    def test_gates_and_rules_present(self):
        text = norm(skill_text())
        missing = [phrase for phrase in GATE_PHRASES if norm(phrase) not in text]
        self.assertEqual(missing, [], "gate or rule phrases missing from SKILL.md")


if __name__ == "__main__":
    unittest.main()
