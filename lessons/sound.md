# Lessons: the sound bed

Part of the skill's lessons; `lessons.md` is the index of every tag and says what a lesson is and how to add
one. Read this file when you enter the stage it serves (SKILL.md: "What to read when" and the stage's "Read first").

## Sound

- **[steps-pitchless] Footsteps must be pitchless thuds.** Scan 1 v4.
  - A few decaying sine modes sounded "like a drop of water falling from a height into a metal bucket".
  - Rule: drive a dense, heavily damped modal floor (wood) or a dense noise contact response (stone) with
    force pulses.
  - *Enforced: a project tool (`stepcheck.py`): tonality near the 10 dB thud baseline. The bad step
    scored 50 dB.*
- **[sandpaper] No sole scuffs, and a quiet rustle.** Scan 1.
  - Scuffs and clothing rustle read as "sandpaper".
  - Rule: scuff off, rustle at −26 dB.
  - *Enforced: a project tool (`audio.py --stems`).*
- **[surface] Take the floor material from the splats.**
  - Rule: classify the splat color under each step (hardwood or rug; marble or terrazzo) and switch the
    step sound at the boundary.
  - *Enforced: a project tool (`audio.py`).*
- **[reverb] Use diffuse reverb only.**
  - Rule: early reflections are short noise bursts, never single-sample spikes. Crossfade the acoustics
    where the walker moves between spaces.
  - *Enforced: habit.*
- **[dead-air] No dead air under a voiceover.** Scan 2 v4.
  - The voice-only mix had "dead space".
  - Rule: keep the phone sound bed under the voice, ducked. In the pauses it sits at about −44 dBFS median,
    and nothing falls below −55 dBFS.
  - *Enforced: a project tool (`mixcheck.py`); `vidqa` reports digital-silence runs.*
- **[sidechain-tail] ffmpeg's `sidechaincompress` stops early.** Scan 2 v6.
  - It cut the last ~150 ms, the record-stop tap, to digital silence.
  - Rule: `apad` its inputs, and trim the output to the picture's exact sample count.
  - *Enforced: preflight (checks for `apad`); `vidqa` checks silence runs and audio length.*
- **[place-sound] A change of place has to be heard in the balance, not only in the content.** Scan 5 v2 → v3.
  - The reviewer: "I didn't really notice any sound design change once the person stepped through." The two places
    had different beds, steps and reverb, but the portal's own sound was louder than both and masked the change.
  - Rule: the effect sits under the beds, not over them, and drops once the walker is through (13 dB here). The two
    beds differ in spectrum, not just level: open air up to 12 kHz against an enclosed place low-passed at 5 kHz. Measure the
    second before and the second after: the 6–12 kHz band fell 18 dB and the centroid went from 2757 to 414 Hz.
  - Not verified by ear by the maker; the user approved it.
  - The test, made general and calibrated on those two versions: the second before the crossing against the second
    after, per octave, as the level between events (the median of 50 ms frames). The largest change in any octave
    that carries the sound was 2.4 dB in the version where nothing was noticed and 13.9 dB in the approved one. The
    pass mark sits between them, at 10 dB, and is the film's to set (`CROSSING_DB`).
  - A change that is only a drop in level does not pass. A throwaway third place, open air after an enclosed one,
    measured 8.2 dB in its best octave on the first pass: everything fell together as the ring went behind. Taking
    the open place's far rumble well under the enclosed one's low drone gave 10.1 dB. Design the difference; do not count on it.
  - A room leaves with its place. The starter's two example places, run on that chain, failed on stepping OUT of
    the hall: 9.2 dB. They had only ever been run in one direction, into the hall. Giving the hall a low
    drone that the open air lacks was not enough either (5.8 dB, then 8.9 with more of it): the hall's return, a
    1.5 s tail of the last steps and of the ring, kept ringing at full level in the open air. The engine now takes a
    room's return out with its bed once the lens has left (the ring is one-sided: nothing of the room comes from
    behind it). After that: 13.3 dB for the examples, and the chain's own crossing went from 10.1 to 12.5 dB. A film
    that never leaves its hall is untouched: the approved film's bed is still the same file, byte for byte.
  - Run a starter's example the way a new film will: every check, in both directions, on more than two places.
  - What the test cannot tell. It reads the finished file, so a ring's own sound dropping behind the lens counts as
    change. In the approved film the 13.9 dB is the top octave, where the ring's fizz sat 7.5 dB above the open
    place's own air (-32.8 against -40.3 dBFS). Most of that reading is the fizz going dull; without it the same
    octave falls about 5 dB (read off the layers, not rendered without the ring). The two beds do differ on their own (8 to 26 dB per octave from 700 Hz up, measured
    layer by layer), but the test did not show that. It says the sound changes at the crossing. Whether the PLACES
    differ, read the layers (`audio.py --stems`). A measure of the two beds alone is not built (`projects.md`).
  - Every level, pass mark and recipe is the film's (`tools/audio_places.py`); the engine (`tools/placesound.py`)
    has none. It was proved on the approved film: rebuilt from its recipes, the bed and all 14 of its layers came out
    sample for sample. On a chain, every layer was silent outside its own place or its own ring's clock.
  - *Enforced: project tools (`bedcheck.py` fails a crossing under the film's mark; `audio.py` fails a ring that is
    not 10 dB down once the lens is through; `stepcheck.py` fails two floors that sound alike; `placesound.py` takes
    a room's return out with its place); preflight warns while the sound is still the starter's placeholder. None of
    it is hearing: a person listens before it is sent.*
- **[audio-length] The audio must be as long as the picture.**
  - With `-shortest`, a short voice track drops the last video frame.
  - *Enforced: `vidqa` (frame count and audio duration).*
