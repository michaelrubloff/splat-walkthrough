from difflib import get_close_matches
from functools import lru_cache
from pathlib import Path
import re

from . import config


ENTRIES = ("walk-director", "splat-doctor", "sound-stage", "place-shifter")


@lru_cache(maxsize=2)
def _read(repo):
    entries = {}
    for path in [repo / "lessons.md", *sorted((repo / "lessons").glob("*.md"))]:
        text = path.read_text(encoding="utf-8")
        for part in re.split(r"(?m)(?=^- \*\*\[)", text):
            match = re.match(r"^- \*\*\[([\w-]+)\]", part)
            if match:
                body = re.split(r"\n##", part, maxsplit=1)[0].strip()
                entries[match[1]] = re.sub(r"(?i)\bscan\s+\d+\b", "a capture", body)
    rows = []
    for line in (repo / "diagnose.md").read_text(encoding="utf-8").splitlines():
        cells = [c.strip() for c in line.strip("|").split("|")]
        if not line.startswith("|") or len(cells) != 5 or not re.search(r"\[[\w-]+\]", cells[-1]):
            continue
        row = dict(zip(("says", "first_test", "usual_cause", "fix", "tag"), cells))
        row["tag"] = re.search(r"\[[\w-]+\]", row["tag"])[0]
        row["can_measure"] = not re.match("stills|look|contact sheet|compare titles", row["first_test"], re.I)
        rows.append(row)
    return entries, rows


def lesson(tag):
    entries, _ = _read(Path(config.load()["repo"]))
    key = tag.strip().strip("[]").lower()
    if key not in entries:
        raise ValueError("Unknown lesson. Try " + ", ".join(get_close_matches(key, entries, n=5, cutoff=0.15)) + ".")
    return entries[key]


def how_to(entry):
    if entry not in ENTRIES:
        raise ValueError("Choose " + ", ".join(ENTRIES) + ".")
    text = (Path(config.load()["repo"]) / "perplexity/skills" / entry / "SKILL.md").read_text(encoding="utf-8")
    return re.sub(r"\A---\s*\n.*?\n---\s*\n", "", text, flags=re.S).strip()


def diagnose_words(words):
    _, rows = _read(Path(config.load()["repo"]))
    stop = set("a an the to of on when this there their only at it is with in i my looks like and".split())
    def tokens(s):
        return set(re.findall(r"[\w]+", s.lower())) - stop
    query = tokens(words)
    ranked = sorted(rows, key=lambda r: len(query & tokens(r["says"])), reverse=True)
    return [r.copy() for r in ranked if query & tokens(r["says"])][:3]
