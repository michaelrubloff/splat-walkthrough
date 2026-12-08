"""Voiceover with ElevenLabs (the delivery voice), on the same timeline as tools/vo.py.

usage:
  <venv python> -I tools/vo_eleven.py audition [Brian George Daniel Bill Roger]   -> tts/audition_el/*.wav + report
  <venv python> -I tools/vo_eleven.py synth --voice Brian [--model eleven_v4]
      -> tts/out/line_NN.wav + line_NN.words.json (word timings from ElevenLabs' character alignment),
         public/vo.wav (48 kHz, placed on the film's timeline: the windows in tools/vo.py LINES)

The API key is read from ELEVENLABS_API_KEY (process env, else the Windows User environment). Never printed.
Each line is requested with previous_text/next_text so prosody flows across lines, and a fixed seed for repeatability.
A line that overruns its window is re-requested faster (voice_settings.speed, at most MAX_SPEED).
<venv python> = the TTS venv's Python: .venv-tts/Scripts/python on Windows, .venv-tts/bin/python on macOS and Linux
"""
import base64
import io
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.signal import resample_poly

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
from vo import LINES, VIDEO_LEN, trim  # noqa: E402

API = "https://api.elevenlabs.io"
SR_OUT = 48000
MODEL = "eleven_v4"
SEED = 1876
BASE_SPEED = 0.95
MAX_SPEED = 1.12
SETTINGS = {"stability": 0.55, "similarity_boost": 0.8, "style": 0.15, "use_speaker_boost": True}
# The script as the narrator reads it on ElevenLabs: the approved text with respellings for words the voice reads
# inconsistently (a name that drifts between two pronunciations across lines). Fill RESPELL per script, e.g.
# {"Hyphen-Joined-Title": "Hyphen Joined Title", "Surname": "Phonetic-spelling"}; check each with `try` first.
RESPELL: dict[str, str] = {}
TEXT = []
for _, _, _t in LINES:
    for _a, _b in RESPELL.items():
        _t = _t.replace(_a, _b)
    TEXT.append(_t)
# Homophones and numbers Whisper may write differently from the script: not reading errors. Lower case; numbers are
# matched as substrings, words whole. Examples: {"1995": "nineteen ninety-five", "2,000": "two thousand", "grey": "gray"}.
SAME: dict[str, str] = {}
# Whisper's spellings of names it doesn't know (regex on the lower-cased transcript -> the script's word). Example:
# [(r"\ba[ -]?cme\b", "acme")]. The pronunciation itself is checked by ear (or with accent.py), not here.
HEARD_AS: list[tuple[str, str]] = []
MAX_TAKES = 6
# 0-based script lines read in the audition: pick the ones with the names and terms the narrator must get right
AUDITION_LINES = (0, 1)
OVERRUN_GUARD = 0.4  # a line may run past its window, but must end this long before the next line starts


def key():
    k = os.environ.get("ELEVENLABS_API_KEY")
    if not k and sys.platform == "win32":
        import winreg
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as h:
            k = winreg.QueryValueEx(h, "ELEVENLABS_API_KEY")[0]
    if not k:
        raise SystemExit("ELEVENLABS_API_KEY not set")
    return k


def call(path, body=None):
    req = urllib.request.Request(API + path, data=None if body is None else json.dumps(body).encode(),
                                 headers={"xi-api-key": key(), "Content-Type": "application/json"},
                                 method="GET" if body is None else "POST")
    import time
    for attempt in range(4):  # a dropped connection (e.g. WinError 10060) is retried, not fatal
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            raise RuntimeError(f"HTTP {e.code}: {e.read()[:400].decode(errors='replace')}") from None
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            if attempt == 3:
                raise
            print(f"  network error ({e}); retrying in {5 * (attempt + 1)} s")
            time.sleep(5 * (attempt + 1))


def voice_ids():
    return {v["name"].split(" - ")[0]: v["voice_id"] for v in call("/v2/voices?page_size=100")["voices"]}


def tts(voice_id, text, speed, prev=None, nxt=None, model=MODEL):
    body = {"text": text, "model_id": model, "seed": SEED,
            "voice_settings": dict(SETTINGS, speed=round(speed, 3))}
    if prev:
        body["previous_text"] = prev
    if nxt:
        body["next_text"] = nxt
    last = None
    for fmt in ("pcm_44100", "mp3_44100_192"):
        try:
            r = call(f"/v1/text-to-speech/{voice_id}/with-timestamps?output_format={fmt}", body)
        except RuntimeError as e:
            last = e
            if "output_format" in str(e) or "HTTP 403" in str(e):
                continue
            raise
        raw = base64.b64decode(r["audio_base64"])
        if fmt.startswith("pcm"):
            x, sr = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0, 44100
        else:
            x, sr = sf.read(io.BytesIO(raw), dtype="float32")
        return x, sr, r.get("alignment") or r.get("normalized_alignment"), fmt
    raise last


def words_from_alignment(al, offset):
    """Character alignment -> [(word, start, end)] in seconds, shifted by -offset (the trim)."""
    out, cur, t0, t1 = [], "", None, None
    for ch, a, b in zip(al["characters"], al["character_start_times_seconds"], al["character_end_times_seconds"]):
        if ch.isspace():
            if cur:
                out.append((cur, t0 - offset, t1 - offset))
            cur, t0 = "", None
            continue
        if t0 is None:
            t0 = a
        cur, t1 = cur + ch, b
    if cur:
        out.append((cur, t0 - offset, t1 - offset))
    return out


def trim_offset(x, sr, thresh_db=-45.0, pad=0.03):
    env = np.abs(x)
    idx = np.where(env > np.max(env) * 10 ** (thresh_db / 20))[0]
    return max(0, idx[0] - int(pad * sr)) / sr if len(idx) else 0.0


def audition(names):
    from voices import f0_track, norm  # same measurements as the Kokoro audition
    from faster_whisper import WhisperModel
    import difflib
    ids = voice_ids()
    passage = " ".join(TEXT[i] for i in AUDITION_LINES if i < len(TEXT))
    out = ROOT / "tts" / "audition_el"
    out.mkdir(parents=True, exist_ok=True)
    asr = WhisperModel("small.en", device="cpu", compute_type="int8",
                       download_root=str(ROOT / "tts" / "models" / "whisper"))
    rows = []
    for n in names:
        x, sr, _, fmt = tts(ids[n], passage, BASE_SPEED)
        sf.write(out / f"{n}.wav", x, sr)
        f0 = f0_track(x, sr)
        segs, _ = asr.transcribe(resample_poly(x, 16000, sr).astype(np.float32), language="en", beam_size=5)
        a, b = norm(passage), norm(" ".join(s.text for s in segs))
        ops = difflib.SequenceMatcher(a=a, b=b).get_opcodes()
        err = sum(max(i2 - i1, j2 - j1) for op, i1, i2, j1, j2 in ops if op != "equal")
        bad = "; ".join(f"{' '.join(a[i1:i2])}->{' '.join(b[j1:j2])}" for op, i1, i2, j1, j2 in ops if op != "equal")
        rows.append((n, np.median(f0), np.percentile(f0, 90) - np.percentile(f0, 10), 60 * len(a) / (len(x) / sr), err, bad, fmt))
    rows.sort(key=lambda r: r[1])
    print(f"model {MODEL}, speed {BASE_SPEED}")
    print(f"{'voice':10s} {'F0 med':>7s} {'F0 p10-90':>9s} {'wpm':>5s} {'errs':>4s}  format         differences")
    for r in rows:
        print(f"{r[0]:10s} {r[1]:7.1f} {r[2]:9.1f} {r[3]:5.0f} {r[4]:4d}  {r[6]:14s} {r[5]}")


def qa_tokens(s):
    import re
    s = s.lower()
    # Whisper does not know every name: its spellings of one are not misreadings (HEARD_AS).
    for pat, word in HEARD_AS:
        s = re.sub(pat, word, s)
    for a, b in SAME.items():
        if a[0].isdigit():
            s = s.replace(a, b)
    s = re.sub(r"[^a-z' ]", " ", s.replace("-", " "))
    return [SAME.get(w.strip("'"), w.strip("'")) for w in s.split() if w.strip("'")]


def synth(name, model, only=None):
    """Generate every line, or only the 1-based line numbers in `only` (the others keep their files in tts/out)."""
    import difflib
    from faster_whisper import WhisperModel
    asr = WhisperModel("small.en", device="cpu", compute_type="int8",
                       download_root=str(ROOT / "tts" / "models" / "whisper"))
    ids = voice_ids()
    od = ROOT / "tts" / "out"
    od.mkdir(parents=True, exist_ok=True)
    clips, report = [], []
    global SEED
    for i, (t0, t1, _) in enumerate(LINES):
        if only and (i + 1) not in only:
            y, sr = sf.read(str(od / f"line_{i + 1:02d}.wav"), dtype="float32")
            clips.append((t0, y, sr))
            report.append({"line": i + 1, "start": t0, "window": round(t1 - t0, 2), "dur": round(len(y) / sr, 2),
                           "kept": True})
            continue
        text = TEXT[i]
        prev = TEXT[i - 1] if i else None
        nxt = TEXT[i + 1] if i + 1 < len(TEXT) else None
        limit = (LINES[i + 1][0] if i + 1 < len(LINES) else VIDEO_LEN) - OVERRUN_GUARD - t0
        best = None
        for take in range(MAX_TAKES):
            SEED = 1876 + 101 * take
            speed = BASE_SPEED
            x, sr, al, fmt = tts(ids[name], text, speed, prev, nxt, model)
            if len(trim(x, sr)) / sr > limit:  # only when it would collide with the next line: a gentle speed-up
                speed = min(1.06, speed * (len(trim(x, sr)) / sr) / limit * 1.02)
                x, sr, al, fmt = tts(ids[name], text, speed, prev, nxt, model)
            off = trim_offset(x, sr)
            y = trim(x, sr)
            segs, _ = asr.transcribe(resample_poly(y, 16000, sr).astype(np.float32), language="en", beam_size=5)
            heard = " ".join(s.text.strip() for s in segs)
            a, b = qa_tokens(text), qa_tokens(heard)
            ops = difflib.SequenceMatcher(a=a, b=b).get_opcodes()
            err = sum(max(i2 - i1, j2 - j1) for op, i1, i2, j1, j2 in ops if op != "equal")
            over = max(0.0, len(y) / sr - limit)
            score = (err, over)
            if best is None or score < best[0]:
                best = (score, x, sr, al, off, y, speed, take, heard)
            print(f"  line {i + 1} take {take + 1}: errs {err}, {len(y) / sr:.2f}s (limit {limit:.2f}), heard: {heard}")
            if err == 0 and over == 0:
                break
        (err, over), x, sr, al, off, y, speed, take, heard = best
        sf.write(od / f"line_{i + 1:02d}.wav", y, sr)
        (od / f"line_{i + 1:02d}.words.json").write_text(json.dumps(words_from_alignment(al, off)), encoding="utf-8")
        clips.append((t0, y, sr))
        report.append({"line": i + 1, "start": t0, "window": round(t1 - t0, 2), "dur": round(len(y) / sr, 2),
                       "speed": round(speed, 3), "take": take + 1, "errs": err})
    place(clips, report, fmt, name, model)


def place(clips=None, report=None, fmt="", name="", model=""):
    """Lay the trimmed line files on the timeline -> public/vo.wav (also usable alone after a single-line retake)."""
    if clips is None:
        od = ROOT / "tts" / "out"
        clips, report = [], []
        for i, (t0, _, _) in enumerate(LINES):
            y, sr = sf.read(str(od / f"line_{i + 1:02d}.wav"), dtype="float32")
            clips.append((t0, y, sr))
            report.append({"line": i + 1, "start": t0, "dur": round(len(y) / sr, 2)})
    track = np.zeros(int(VIDEO_LEN * SR_OUT), dtype=np.float32)
    for n, (t0, y, sr) in enumerate(clips):
        z = resample_poly(y, SR_OUT, sr).astype(np.float32)
        a = int(t0 * SR_OUT)
        b = min(len(track), a + len(z))
        track[a:b] += z[: b - a]
        nxt = LINES[n + 1][0] if n + 1 < len(LINES) else VIDEO_LEN
        report[n]["clear_to_next"] = round(nxt - (t0 + len(z) / SR_OUT), 2)
    sf.write(ROOT / "public" / "vo.wav", track, SR_OUT, subtype="FLOAT")
    for r in report:
        print(json.dumps(r) + ("" if r["clear_to_next"] >= 0.25 else "  <-- too close"))
    spoken = sum(len(y) / sr for _, y, sr in clips)
    words = sum(len(t.split()) for t in TEXT)
    print(f"{len(LINES)} lines, {spoken:.1f} s spoken, {60 * words / spoken:.0f} wpm, voice {name}, model {model}, {fmt}")


def retake(n, word, name="Brian", model=MODEL):
    """Re-generate ONE line (1-based n) in several variants and rank them by rhoticity of `word` (accent proxy:
    lower F3 = American r) plus a Whisper check. Writes tts/retake/line{n}_*.wav/.words.json; changes nothing else."""
    import difflib
    from faster_whisper import WhisperModel
    from accent import rhotic_f3
    global SEED, SETTINGS
    asr = WhisperModel("small.en", device="cpu", compute_type="int8",
                       download_root=str(ROOT / "tts" / "models" / "whisper"))
    ids = voice_ids()
    i = n - 1
    text = TEXT[i]
    prev = TEXT[i - 1] if i else None
    nxt = TEXT[i + 1] if i + 1 < len(TEXT) else None
    limit = (LINES[i + 1][0] if i + 1 < len(LINES) else VIDEO_LEN) - OVERRUN_GUARD - LINES[i][0]
    od = ROOT / "tts" / "retake"
    od.mkdir(parents=True, exist_ok=True)
    base = dict(SETTINGS)
    rows = []
    for ctx, p, q in (("ctx", prev, nxt), ("prev", prev, None), ("none", None, None)):
        for stab in (0.55, 0.75):
            for seed in (1876, 1977, 2078):
                SEED, SETTINGS = seed, dict(base, stability=stab)
                x, sr, al, fmt = tts(ids[name], text, BASE_SPEED, p, q, model)
                off = trim_offset(x, sr)
                y = trim(x, sr)
                words = words_from_alignment(al, off)
                tag = f"line{n}_{ctx}_s{int(stab * 100)}_{seed}"
                sf.write(od / f"{tag}.wav", y, sr)
                (od / f"{tag}.words.json").write_text(json.dumps(words), encoding="utf-8")
                f3 = rhotic_f3(od / f"{tag}.wav", words, word)
                segs, _ = asr.transcribe(resample_poly(y, 16000, sr).astype(np.float32), language="en", beam_size=5)
                ops = difflib.SequenceMatcher(a=qa_tokens(text), b=qa_tokens(" ".join(s.text for s in segs))).get_opcodes()
                err = sum(max(i2 - i1, j2 - j1) for op, i1, i2, j1, j2 in ops if op != "equal")
                rows.append((f3 or 9999, err, len(y) / sr, tag))
    SETTINGS = base
    rows.sort(key=lambda r: (r[1], r[2] > limit, r[0]))
    print(f"line {n}: '{text}'  (lower F3 = a more American r; compare with the same word in an approved take)")
    for f3, err, dur, tag in rows:
        print(f"  F3 {f3:6.0f} Hz  errs {err}  {dur:4.2f}s{' (too long)' if dur > limit else ''}  {tag}")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    args = sys.argv[1:]
    if args and args[0] == "audition":
        audition(args[1:] or ["Brian", "George", "Daniel", "Bill", "Roger"])
    elif args and args[0] == "try":  # try "<text>" ["<text>" ...] [--voice Brian] [--line N]: how Whisper hears
        # each phrasing, read in the context of script line N (1-based: the lines before and after it), if given
        from faster_whisper import WhisperModel
        asr = WhisperModel("small.en", device="cpu", compute_type="int8",
                           download_root=str(ROOT / "tts" / "models" / "whisper"))
        opts = {args[k]: args[k + 1] for k in range(1, len(args) - 1) if args[k].startswith("--")}
        v = opts.get("--voice", "Brian")
        n = int(opts.get("--line", 0))
        prev = TEXT[n - 2] if 2 <= n <= len(TEXT) + 1 else None
        nxt = TEXT[n] if 0 < n < len(TEXT) else None
        ids = voice_ids()
        for t in [a for k, a in enumerate(args[1:], 1) if not a.startswith("--") and not args[k - 1].startswith("--")]:
            for s in (1876, 1977):
                SEED = s
                x, sr, _, _ = tts(ids[v], t, BASE_SPEED, prev, nxt)
                segs, _ = asr.transcribe(resample_poly(trim(x, sr), 16000, sr).astype(np.float32), language="en")
                print(f"[{s}] {t}\n       heard: {' '.join(x.text.strip() for x in segs)}")
    elif args and args[0] == "retake":  # retake <line> <word>: variants of one line ranked by accent proxy
        retake(int(args[1]), args[2])
    elif args and args[0] == "use":  # use <line> <tag>: put a retake in place, then re-lay the timeline
        n, tag = int(args[1]), args[2]
        rd, od = ROOT / "tts" / "retake", ROOT / "tts" / "out"
        for ext in (".wav", ".words.json"):
            (od / f"line_{n:02d}{ext}").write_bytes((rd / f"{tag}{ext}").read_bytes())
        place()
    elif args and args[0] == "synth":
        v = args[args.index("--voice") + 1] if "--voice" in args else "Brian"
        m = args[args.index("--model") + 1] if "--model" in args else MODEL
        only = {int(k) for k in args[args.index("--lines") + 1].split(",")} if "--lines" in args else None
        synth(v, m, only)
    else:
        print(__doc__)
