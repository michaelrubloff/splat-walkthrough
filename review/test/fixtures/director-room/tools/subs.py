"""Subtitles for the voiceover, timed from the synthesized speech itself (Whisper word timestamps).

usage: <venv python> -I tools/subs.py
writes tts/subs.ass (styled, burned in by tools/mixvo.py; not over the end card) and out/<project>_vo.srt (all cues)

Conventions (broadcast/streaming style): at most 2 lines, broken at phrase boundaries (<= 42 characters per line
in 16:9, <= 28 in 9:16, <= 32 in 1:1 and 4:5); titles of works in italics; numbers as numerals; a cue appears with
its first word and holds ~0.4 s after its last, at least 1.2 s on screen, never overlapping, snapped to frames, with
a 2-frame gap between cues; reading speed is reported (aim <= 20 characters/second).
The layout follows the project shape in tools/out/timeline.json (9:16 raises MarginV to 340 above phone controls
and social captions, with larger 50 px type and shorter lines).
<venv python> = the TTS venv's Python: .venv-tts/Scripts/python on Windows, .venv-tts/bin/python on macOS and Linux
"""
import difflib
import json
import re
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
from vo import LINES, VIDEO_LEN  # noqa: E402

FPS = 30
LEAD, HOLD, MIN_DUR, GAP = 0.08, 0.4, 1.2, 2 / FPS

# Cues per voiceover line, per film: tools/cues.json (a newline = line break, *...* = italics for titles of works).
CUES = json.loads((ROOT / "tools" / "cues.json").read_text(encoding="utf-8"))
NAME = ROOT.name  # output names follow the project folder
# Cues spoken over the end card are not burned in (the card shows the same words); the SRT keeps them.
_tl = json.loads((ROOT / "tools" / "out" / "timeline.json").read_text(encoding="utf-8"))
WALK_LEN = _tl["frames"] / _tl["fps"]
SHAPE = _tl.get("shape", "16:9")

# Per-shape subtitle layout: (PlayResX, PlayResY, fontSize, maxChars, marginL, marginR, marginV, outline, shadow, blur).
# 16:9 matches the broadcast layout unchanged. 9:16 uses shorter lines (<= 28 chars), 50 px type for handheld
# readability, and MarginV 340 (~17.7% from bottom) to clear phone controls and social captions while sitting below
# the branding lower third (Brand.tsx subBandFor -> 540 px).
SUB_LAYOUT = {
    "16:9": (1920, 1080, 42, 42, 160, 160,  62, 2.4, 0.8, 2.5),
    "9:16": (1080, 1920, 50, 28, 100, 100, 340, 2.8, 0.9, 2.8),
    "4:5":  (1080, 1350, 44, 32,  90,  90, 110, 2.5, 0.8, 2.5),
    "1:1":  (1080, 1080, 42, 32,  90,  90,  72, 2.4, 0.8, 2.5),
}


# Spellings that differ between the cues and the timed words (lower case, substring replacements applied to both):
# respellings the narrator was given (tools/vo_eleven.py RESPELL, reversed) and numbers written as numerals in the cues
# but spoken as words. Fill per script, e.g. {"phonetic-spelling": "surname", "1995": "nineteen ninety-five"}.
SAME: dict[str, str] = {}


def toks(s):
    s = s.lower().replace("*", "").replace("-", " ").replace("—", " ").replace(",000", "000")
    for a, b in SAME.items():
        s = s.replace(a, b)
    s = re.sub(r"[^a-z' ]", " ", s)
    return [w.strip("'") for w in s.split() if w.strip("'")]


def snap(t):
    return round(t * FPS) / FPS


def ts_srt(t):
    ms = int(round(t * 1000))
    return f"{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}"


def ts_ass(t):
    cs = int(round(t * 100))
    return f"{cs // 360000:d}:{cs // 6000 % 60:02d}:{cs // 100 % 60:02d}.{cs % 100:02d}"


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    assert len(CUES) == len(LINES)
    asr = None
    cues = []  # (start, end, text)
    for li, (t0, _, _) in enumerate(LINES):
        words = []  # (token, start, end) in video time; a word may expand to several tokens
        aligned = ROOT / "tts" / "out" / f"line_{li + 1:02d}.words.json"
        if aligned.exists():  # ElevenLabs character alignment (tools/vo_eleven.py): exact, no ASR needed
            for w, a, b in json.loads(aligned.read_text(encoding="utf-8")):
                for t in toks(w):
                    words.append((t, t0 + a, t0 + b))
        else:  # local Kokoro voice: time from Whisper word timestamps
            import soundfile as sf
            from faster_whisper import WhisperModel
            from scipy.signal import resample_poly
            if asr is None:
                asr = WhisperModel("small.en", device="cpu", compute_type="int8",
                                   download_root=str(ROOT / "tts" / "models" / "whisper"))
            x, sr = sf.read(str(ROOT / "tts" / "out" / f"line_{li + 1:02d}.wav"), dtype="float32")
            segs, _ = asr.transcribe(resample_poly(x, 16000, sr).astype(np.float32), language="en",
                                     word_timestamps=True, beam_size=5)
            for s in segs:
                for w in s.words:
                    for t in toks(w.word):
                        words.append((t, t0 + w.start, t0 + w.end))
        heard = [w[0] for w in words]
        cue_toks = [toks(c) for c in CUES[li]]
        script = [t for ct in cue_toks for t in ct]
        # map each script token to a heard token index (equal/replace blocks map positionally)
        m = {}
        for op, i1, i2, j1, j2 in difflib.SequenceMatcher(a=script, b=heard).get_opcodes():
            if op in ("equal", "replace"):
                for d in range(i2 - i1):
                    m[i1 + d] = min(j1 + d, j2 - 1) if j2 > j1 else None
        k = 0
        for ci, ct in enumerate(cue_toks):
            idx = [m.get(k + d) for d in range(len(ct)) if m.get(k + d) is not None]
            if not idx:
                raise SystemExit(f"line {li + 1} cue {ci + 1}: no timed words")
            cues.append([words[idx[0]][1], words[idx[-1]][2], CUES[li][ci]])
            k += len(ct)
    # timing rules
    for i, c in enumerate(cues):
        c[0] = snap(max(0.0, c[0] - LEAD))
    for i, c in enumerate(cues):
        nxt = cues[i + 1][0] if i + 1 < len(cues) else snap(VIDEO_LEN)
        end = max(c[1] + HOLD, c[0] + MIN_DUR)
        if nxt - end < 0.5:  # cues close together: chain them instead of flashing a short gap
            end = nxt - GAP
        c[1] = snap(min(end, nxt - GAP))
    # reports + files
    res_x, res_y, size, max_chars, ml, mr, mv, outline, shadow, blur = SUB_LAYOUT.get(SHAPE, SUB_LAYOUT["16:9"])
    srt, events = [], []
    worst = 0.0
    for i, (a, b, text) in enumerate(cues):
        plain = text.replace("*", "")
        for ln in plain.split("\n"):
            assert len(ln) <= max_chars, f"cue {i + 1} line too long for {SHAPE} ({len(ln)} > {max_chars}): {ln}"
        cps = len(plain.replace("\n", " ")) / (b - a)
        worst = max(worst, cps)
        print(f"{i + 1:2d}  {a:6.2f}-{b:6.2f}  {b - a:4.2f}s  {cps:4.1f} cps  {plain.replace(chr(10), ' / ')}")
        srt.append(f"{i + 1}\n{ts_srt(a)} --> {ts_srt(b)}\n{re.sub(r'[*](.+?)[*]', r'<i>\1</i>', text)}\n")
        # soft dark halo (blurred outline at ~80% opacity): legible over bright, busy surfaces without a box
        ass = f"{{\\blur{blur:g}}}" + re.sub(r"[*](.+?)[*]", r"{\\i1}\1{\\i0}", text).replace("\n", "\\N")
        if a < WALK_LEN - 0.5:  # not over the end card
            events.append(f"Dialogue: 0,{ts_ass(a)},{ts_ass(b)},Sub,,0,0,0,,{ass}")
    print(f"{len(cues)} cues, max reading speed {worst:.1f} cps ({SHAPE}, {res_x}x{res_y}, {size} px, MarginV {mv}, <= {max_chars} chars/line)")
    (ROOT / "out" / f"{NAME}_vo.srt").write_text("\n".join(srt), encoding="utf-8")
    header = f"""[Script Info]
ScriptType: v4.00+
PlayResX: {res_x}
PlayResY: {res_y}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Sub,{FONT},{size},&H0050DCFF,&H0050DCFF,&H30000000,&H80000000,0,0,0,0,100,100,0.4,0,1,{outline},{shadow},2,{ml},{mr},{mv},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    (ROOT / "tts" / "subs.ass").write_text(header + "\n".join(events) + "\n", encoding="utf-8")


# The subtitle font: one that comes with the system, so libass finds it wherever the film is mixed (tools/ff.py
# subs_filter). The burn-in must run on the same kind of system as this script: the name is written into subs.ass.
FONT = {"win32": "Segoe UI Semibold", "darwin": "Helvetica Neue Medium"}.get(sys.platform, "DejaVu Sans")
SIZE = 42  # ~3.9% of frame height: low profile, still legible on a phone

if __name__ == "__main__":
    main()
