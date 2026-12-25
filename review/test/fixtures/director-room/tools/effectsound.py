"""The sounds of the film's effects (src/blocking.ts SOUNDS), added to the sound bed as the final mix is made.

mixbed.py and mixvo.py call film_bed() by themselves, so a film's sounds are always the ones in tools/out/sound.json
(scripts/export-timeline.mts). A film with no cues gets its own bed back and pays nothing. public/ambience.wav is never
changed: the bed with the sounds is tools/out/bed_fx.wav.

Every sound is noise shaped by filters and envelopes, with no tone in it ([steps-pitchless]). Its level follows the
loudness of the bed it goes over. src/sound.ts says which effect makes which sound.
Run by itself it prints the table of cues and writes the sounds alone, for listening: tools/out/fx_layer.wav, and with
--stems each cue in a file of its own (tools/out/fx_stem_01_wave.wav ...).

usage: python -I tools/effectsound.py [--stems]
"""
import json
import math
import os
import re
import sys
import tempfile
import zlib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ff

SR = 48000
DOC = "tools/out/sound.json"
BED_FX = "tools/out/bed_fx.wav"
EXPORT = "run node scripts/export-timeline.mts"
STEADY = {"hush", "wind"}  # they last as long as the effect; the others pass
MAX_CUES = 256
SILENT_BED = -36.0  # LUFS to work from when the bed has nothing to measure
STAY_FADE = 0.15  # seconds, where the lens leaves the sound's place


def load():
    """numpy and scipy, only for a film with cues."""
    global np, signal
    import numpy as np
    from scipy import signal


# ---- the sounds: make(seconds, rng) -> (samples, 2), its loudest 400 ms at level 1 ----
def loudest(x):
    """The level of the loudest 400 ms, both channels' power added, as loudness is measured (BS.1770)."""
    power = np.concatenate([[0.0], np.cumsum((np.asarray(x, float) ** 2).sum(1))])
    m = min(len(x), int(0.4 * SR))
    return math.sqrt(max(0.0, float((power[m:] - power[:-m]).max()) / m))


def _step(a, b, u):
    k = np.clip((u - a) / (b - a), 0, 1)
    return k * k * (3 - 2 * k)


def _noise(n, rng, lo, hi, common=0.6):
    """Stereo noise in a band, unit level; the channels share `common` of it."""
    lead = SR // 10  # the filter settles in this and it is cut off
    w = signal.sosfilt(signal.butter(2, [lo, hi], "bandpass", fs=SR, output="sos"), rng.normal(size=(3, n + lead)))[:, lead:]
    w /= np.sqrt((w ** 2).mean(1, keepdims=True)) + 1e-12
    return (common * w[0] + math.sqrt(1 - common ** 2) * w[1:]).T


def _fade(x, start=True, stop=True):
    """At least 5 ms from zero and back to it."""
    k = min(SR // 200, len(x) // 2)
    ramp = np.linspace(0, 1, k + 1)[:k, None]
    if start:
        x[:k] *= ramp
    if stop:
        x[len(x) - k:] *= ramp[::-1]
    return x


def _recipe(shape):
    def make(seconds, rng):
        n = max(2, round(seconds * SR))
        u = np.arange(n) / n
        x = shape(n, u, u * seconds, rng)
        x = _fade(signal.sosfilt(signal.butter(2, 110, "highpass", fs=SR, output="sos"), x, axis=0))  # the phone's microphone
        return x / (loudest(x) + 1e-12)
    return make


def _arrive(n, u, t, rng):
    """Soft air swelling for 60% of the length, a low bloom at the top, then a tail."""
    air = np.where(u < 0.6, _step(0, 0.6, u) ** 1.5, np.exp(-4 * (u - 0.6) / 0.4)) * (1 - _step(0.85, 1, u))
    bloom = np.exp(-((u - 0.62) / 0.13) ** 2)
    return (_noise(n, rng, 450, 3000) * air[:, None] + 0.25 * _noise(n, rng, 2500, 7000) * (air ** 2)[:, None]
            + 0.8 * _noise(n, rng, 110, 320) * bloom[:, None])


def _sweep(n, u, t, rng):
    """A low band giving way to a high one: two fixed bands crossed over, since a moving filter would whistle."""
    over = _step(0.1, 0.8, u)
    env = _step(0, 0.35, u) * (1 - _step(0.45, 1, u))
    return env[:, None] * (_noise(n, rng, 150, 800) * np.sqrt(1 - over)[:, None]
                           + 0.55 * _noise(n, rng, 1500, 6500) * np.sqrt(over)[:, None])


def _wave(n, u, t, rng):
    """A low push, then a slow roll that dies away."""
    push = _step(0, 0.12, u) * np.exp(-np.maximum(0, u - 0.12) / 0.12)
    roll = 0.4 * np.exp(-((u - 0.5) / 0.1) ** 2) + 0.2 * np.exp(-((u - 0.78) / 0.09) ** 2)
    return _noise(n, rng, 110, 300) * (push + roll)[:, None] + 0.3 * _noise(n, rng, 300, 1200) * (push ** 2 + 0.5 * roll)[:, None]


def _fall(n, u, t, rng):
    """Air that darkens as it settles."""
    env = _step(0, 0.2, u) * (1 - _step(0.6, 1, u))
    return env[:, None] * (0.4 * _noise(n, rng, 1500, 6000) * (1 - _step(0.05, 0.5, u))[:, None]
                           + 0.8 * _noise(n, rng, 400, 1500) * (1 - _step(0.2, 0.8, u))[:, None]
                           + _noise(n, rng, 110, 400) * _step(0.1, 0.6, u)[:, None])


def _slow(t, rng, rate):
    """A slow random wobble of about unit size, changing `rate` times a second."""
    points = rng.normal(size=int(t[-1] * rate) + 3)
    k = t * rate
    i = k.astype(int)
    f = _step(0, 1, k - i)
    return np.clip(points[i] * (1 - f) + points[i + 1] * f, -2, 2)


def _hush(n, u, t, rng):
    """Faint, close, fine-grained air."""
    return _noise(n, rng, 1800, 9000, common=0.3) * (1 + 0.3 * _slow(t, rng, 25))[:, None]


def _wind(n, u, t, rng):
    """Low moving air with slow swells."""
    swell = 10 ** (2.5 * _slow(t, rng, 0.6) / 20)
    return _noise(n, rng, 110, 450) * swell[:, None] + 0.35 * _noise(n, rng, 450, 1500) * (swell ** 2)[:, None]


# name: (the sound, its level in dB over the bed's loudness). At most +6: in a film with no voice the mix aims at one
# loudness for the whole film, so a louder sound would turn the steps and the room down.
RECIPES = {
    "arrive": (_recipe(_arrive), 5.0),
    "sweep": (_recipe(_sweep), 4.0),
    "wave": (_recipe(_wave), 6.0),
    "fall": (_recipe(_fall), 2.0),
    "hush": (_recipe(_hush), -4.0),
    "wind": (_recipe(_wind), 0.0),
}


def place(cue, samples):
    """(first sample, the sound from there), cut to the film. Its random seed is its own key, so no cue changes another."""
    rng = np.random.default_rng([1, zlib.crc32(cue["key"].encode("utf-8", "backslashreplace"))])
    make, level = RECIPES[cue["sound"]]
    i0 = round(cue["t0"] * SR)
    i1 = None if cue["t1"] is None else round(cue["t1"] * SR)
    a, b = max(0, i0), samples if i1 is None else min(samples, i1)
    if b - a < 2:
        return 0, np.zeros((0, 2))
    at = np.arange(a, b)
    if cue["steady"]:
        x = make((b - a) / SR, rng)
        rise, fall = cue.get("rise", 0) * SR, cue.get("fall", 0) * SR
        if rise:
            x *= _step(0, rise, at - i0)[:, None]
        if fall and i1 is not None:
            x *= _step(0, fall, i1 - at)[:, None]
    else:
        x = _fade(make((i1 - i0) / SR, rng)[a - i0:b - i0], start=a > i0, stop=b < i1)
    if "stays" in cue:
        gate = np.zeros(b - a)
        for start, stop in cue["stays"]:
            into = np.ones(b - a) if start <= 0 else _step(0, STAY_FADE * SR, at - round(start * SR))
            out = np.ones(b - a) if stop is None else _step(0, STAY_FADE * SR, round(stop * SR) - at)
            gate = np.maximum(gate, np.minimum(into, out))
        x *= gate[:, None]
    return a, x * 10 ** ((level + cue["gain"]) / 20)


def render(doc, samples, peaks=None):
    """All the sounds, (samples, 2), where 0 dB is the bed's loudness. Exact zeros where there is none.
    peaks: a list to add each cue's highest sample to."""
    load()
    layer = np.zeros((samples, 2))
    for cue in doc["cues"]:
        a, x = place(cue, samples)
        layer[a:a + len(x)] += x
        if peaks is not None:
            peaks.append(float(np.abs(x).max()) if len(x) else 0.0)
    return layer


# ---- the film's cues ----
def line(text):
    """Text from a file, for printing only: one line of plain characters, at most 80."""
    return "".join(c if c.isprintable() else " " for c in str(text))[:80]


def fail(why):
    sys.exit(f"FAIL: {why}")


# SOUNDS where it is declared, up to its "="; its type may hold one level of braces. Then what makes the list plainly empty:
# nothing in it, at most a cast after it, and there the statement ends.
_DECLARED = r"\b(?:const|let|var)\s+SOUNDS\s*(?::(?:[^={};]|\{[^={}]*\})*)?=\s*"
_EMPTY = (_DECLARED + r"\[\s*\](?:\s*\b(?:as|satisfies)\b(?:[\w$.\[\] ]|<[\w$. ]*>)*)?"
          r"[^\S\n]*(?:[;,]|\Z|\n\s*(?:[\w$@;,}]|\Z))")


def asked():
    """Does src/blocking.ts have SOUNDS? True, False, or None when it cannot be told here: only the export runs the code."""
    try:
        with open("src/blocking.ts", encoding="utf-8-sig", errors="replace") as f:
            source = f.read()
    except OSError:
        return False
    plain = re.sub(r'"(?:\\.|[^"\\\n])*"|\'(?:\\.|[^\'\\\n])*\'|`(?:\\.|[^`\\])*`|//[^\n]*|/\*.*?\*/',
                   lambda m: " " if m[0].startswith("/") else '""', source, flags=re.S)
    named = len(re.findall(r"\bSOUNDS\b", plain))
    if not named:  # `export *` may bring it from another file; the export leaves sound.json only for a film with cues
        return None if re.search(r"\bexport\s*\*\s*from\b", plain) and os.path.exists(DOC) else False
    if named == 1 and re.search(_EMPTY, plain):
        return False
    return True if re.search(_DECLARED + r"\[\s*\{", plain) else None


def _number(x, low, high):
    return type(x) in (int, float) and low <= x <= high  # NaN is in no range


def _problem(cue):
    """What is wrong with one entry of sound.json, or None."""
    if not isinstance(cue, dict):
        return "is not an object"
    if not isinstance(cue.get("key"), str) or not isinstance(cue.get("from"), str):
        return "needs a key and a from"
    sound = cue.get("sound")
    if not isinstance(sound, str) or sound not in RECIPES:
        return f"has an unknown sound {line(sound)!r}: update the project's tools"
    if cue.get("steady") is not (sound in STEADY):
        return f"says the wrong thing about whether {sound} is steady"
    t0, t1 = cue.get("t0"), cue.get("t1")
    if not _number(t0, -1e5, 1e5) or not (_number(t1, t0, 1e5) and t1 > t0 or t1 is None and cue["steady"]):
        return "has a bad t0 or t1"
    if not cue["steady"] and t1 - t0 > 600:
        return "is over 600 s long"
    if not _number(cue.get("gain"), -24, 12):
        return "has a gain outside -24 to 12"
    if not all(_number(cue.get(k, 0), 0, 1e9) for k in ("rise", "fall")):
        return "has a bad rise or fall"
    stays = cue.get("stays", [])
    if not isinstance(stays, list) or not all(
            isinstance(s, list) and len(s) == 2 and _number(s[0], 0, 1e5) and (s[1] is None or _number(s[1], s[0], 1e5)) for s in stays):
        return "has bad stays"
    return None


def film_doc():
    """The film's cues, checked; None for a film with none."""
    want = asked()
    if want is False:
        return None
    if not os.path.exists(DOC):
        if want:
            fail(f"src/blocking.ts has SOUNDS and {DOC} is missing: {EXPORT}")
        print(f"WARNING: {DOC} is missing, so no effect is heard. If SOUNDS has entries, {EXPORT}")
        return None

    def read(path):
        try:
            with open(path, encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError, RecursionError):
            fail(f"{path} cannot be read: {EXPORT}")
    doc, walk = read(DOC), read("tools/out/timeline.json")
    if not isinstance(doc, dict) or doc.get("format") != "splat-walkthrough-sound" or doc.get("version") != 1:
        fail(f"{DOC} is not a version 1 sound file: update the project's files, then {EXPORT}")
    if not isinstance(walk, dict) or (doc.get("fps"), doc.get("frames")) != (walk.get("fps"), walk.get("frames")):
        fail(f"{DOC} and tools/out/timeline.json are from different walks: {EXPORT}")
    cues = doc.get("cues")
    if not isinstance(cues, list) or len(cues) > MAX_CUES:
        fail(f"{DOC} needs a list of at most {MAX_CUES} cues")
    for i, cue in enumerate(cues):
        why = _problem(cue)
        if why:
            fail(f"{DOC} cues[{i}] {why}")
    if os.path.getmtime("src/blocking.ts") > os.path.getmtime(DOC):
        print(f"WARNING: src/blocking.ts is newer than {DOC}. If the walk, the effects or SOUNDS changed, {EXPORT}")
    return doc if cues else None


def db(x):
    return 20 * math.log10(x) if x > 0 else -math.inf


def _measure(bed):
    """The bed's loudness, and the loudness the sounds are set against."""
    heard = float(ff.loudness(bed, "loudnorm=print_format=json")["input_i"])
    if heard >= -70:
        return heard, heard
    print(f"WARNING: the bed is silent, so the sounds are set as if over {SILENT_BED:g} LUFS")
    return heard, SILENT_BED


def _layer(doc, samples, level):
    """render(), with a line printed for each cue."""
    peaks = []
    layer = render(doc, samples, peaks)
    print(f"effect sounds: {len(doc['cues'])}, set against {level:.1f} LUFS")
    for cue, peak in zip(doc["cues"], peaks):
        print(f"  {cue['t0']:7.2f} s  {cue['sound']:6s}  {line(cue['key']):20s}  {line(cue['from'])}  peak {db(peak) + level:.1f} dBFS")
    over = db(loudest(layer))
    if over > 10:
        print(f"WARNING: together the sounds reach {over:.1f} dB over the bed (10 is a lot): lower their gain")
    return layer


def _write(path, x):
    from scipy.io import wavfile
    part = path + ".part"
    wavfile.write(part, SR, x.astype(np.float32))
    os.replace(part, path)


def film_bed(bed):
    """(the bed to mix, a report). A film with no cues: the path as given, and None."""
    doc = film_doc()
    if doc is None:
        return bed, None
    load()
    before, level = _measure(bed)
    with tempfile.TemporaryDirectory() as tmp:
        raw = os.path.join(tmp, "bed.f32")
        ff.ffmpeg("-i", bed, "-ar", SR, "-ac", 2, "-f", "f32le", raw)
        x = np.fromfile(raw, np.float32).reshape(-1, 2)
    layer = _layer(doc, len(x), level)
    _write(BED_FX, x + (layer * 10 ** (level / 20)).astype(np.float32))  # 32-bit float keeps every bed sample exactly
    after = float(ff.loudness(BED_FX, "loudnorm=print_format=json")["input_i"])
    print(f"  the bed goes from {before:.1f} to {after:.1f} LUFS")
    if math.isfinite(before) and after - before > 2:
        print(f"WARNING: the sounds raise the bed by {after - before:.1f} LU. With no voice in the film, its steps and room "
              "tone come out that much quieter")
    return BED_FX, dict(cues=len(doc["cues"]), before=before, after=after)


def main():
    ap = ff.parser(__doc__)
    ff.option(ap, "--stems", action="store_true")
    a = ap.parse_args()
    ff.start()
    doc = film_doc()
    if doc is None:
        print("no effect is heard in this film (src/blocking.ts SOUNDS)")
        return
    bed = "public/ambience.wav"
    if not os.path.exists(bed):
        fail(f"{bed} is missing: run python -I tools/audio.py first")
    load()
    samples = round(ff.duration(bed) * SR)
    _, level = _measure(bed)
    layer = _layer(doc, samples, level)
    wrote = ["tools/out/fx_layer.wav"]
    _write(wrote[0], layer * 10 ** (level / 20))
    if a.stems:
        for i, cue in enumerate(doc["cues"], 1):
            wrote.append(f"tools/out/fx_stem_{i:02d}_{cue['sound']}.wav")
            _write(wrote[-1], render(dict(doc, cues=[cue]), samples) * 10 ** (level / 20))
    print("wrote " + ", ".join(wrote))


if __name__ == "__main__":
    main()
