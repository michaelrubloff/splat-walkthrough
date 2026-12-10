# Lessons: voiceover, subtitles and branding

Part of the skill's lessons; `lessons.md` is the index of every tag and says what a lesson is and how to add
one. Read this file when you enter the stage it serves (SKILL.md: "What to read when" and the stage's "Read first").

## Voiceover and subtitles

- **[elevenlabs] ElevenLabs is the voice, Kokoro the fallback.** Any ElevenLabs plan with API access
  works; the notes below were measured on the Creator plan.
  - The key lives only in a user-level environment variable, `ELEVENLABS_API_KEY`, never in a file. On
    Windows, read it from the registry, because a key set with setx doesn't reach a process that is already
    running.
  - The plan refuses PCM at 44.1 kHz, so use mp3 at 44.1 kHz, 192 kbps.
  - *Enforced: preflight scans files for keys.*
- **[script-sources] Every claim in the script is sourced.** Scan 2.
  - The script lives in a shared document, with each claim checked against primary sources (for a place, its
    owner's own published records). The reviewer approves the text before any synthesis.
  - *Enforced: habit.*
- **[whisper] Whisper-check every take.**
  - Regenerate any take that doesn't match the script, with a new seed, up to 6 times.
  - Respell names that drift: send a surname the way it is said, not the way it is spelled.
  - Rephrase lines that are misheard on every seed: one line's opening words were heard as another phrase on every
    seed, so the line was reworded to open differently.
  - *Enforced: a project tool (`vo_eleven.py synth`).*
- **[accent] An accent can drift on a single line.** Scan 2 v5.
  - The reviewer heard "a slight British accent" on one line. The cause was the previous_text / next_text
    context, which held region-specific words.
  - Rule: retake only that line without context, and rank the takes with `accent.py` (F3 on r-colored
    vowels, F2 of the GOAT vowel, against the approved lines). Never regenerate approved lines.
  - *Enforced: a project tool (`accent.py`).*
- **[subs-style] Subtitles are a low-profile yellow.**
  - Segoe UI Semibold 42 px in #FFDC50, with a blurred dark outline at about 80% opacity.
  - At most 2 lines of 42 characters, at no more than 18 characters per second, with titles in italics.
  - Cue timing comes from the API's character alignment.
  - Deliver one file with subtitles burned in, and a clean file with the SRT.
  - *Enforced: a project tool (`subs.py`).*
- **[subs-fringe] A red fringe in the Windows viewer doesn't show on YouTube.**
  - It is 4:2:0 chroma bleed from the saturated yellow into the dark halo.
  - If it matters, use a paler yellow (#FFE88C) with a dark olive halo.
  - *Enforced: a project tool (`subred.py`).*

- **[retime] When the walk changes after the voice is approved, re-time it; don't regenerate.** Scan 2 v11.
  - Map each line's start through a piecewise-linear warp built from the matched look starts/ends and stop
    arrivals/departures of the two timelines, so every line starts during the same look. Regenerate the sound bed from
    the new timeline. Here 11 approved takes fitted an 84 → 105 s walk with ≥ 1 s between lines.
  - *Enforced: habit.*

- **[card-fit] The end card has to hold the spoken sign-off.** Scan 4: sign-offs of 5.7–6.0 s overran 5.0–6.3 s cards.
  Rule: card ≥ 0.3 s (the logo's delay) + the sign-off take + 0.5 s tail; start the sign-off as the logo appears; keep
  walk + card within the brief's length (`budget.py` reads the card from `brand.json`). When the walk is re-blocked,
  re-place the approved takes ([retime]): scan 4 v2 kept all 15.
  - *Enforced: project tools (`vo_eleven.place()` flags "too close"; `budget.py`).*

## Branding

- **[brand-research] Build titles and cards on the real identity of the place or organization (`story.md` 9).**
  Scan 4 v1: a neutral placeholder was rejected: "Did you do any research?"
  - Technique: from their own site and pages, take the logo (often an SVG in the page source), color
    tokens, fonts, label styles and motifs; cite them in the README; ask for vector logos if a 4K is likely.
    Downloads need the user's permission.
  - *Enforced: habit.*
- **[brand-layer] Branding is its own alpha layer.** The `Brand` composition renders ProRes 4444
  (`--codec=prores --prores-profile=4444 --pixel-format=yuva444p10le --image-format=png`; without PNG frames Remotion
  refuses); `mixvo.py --brand` lays it over the walk and holds the walk's last frame under the end card;
  `brandcheck.py` keeps the lower third 20 px or more above the subtitles; subtitles are not burned in over the card.
  Small type matters on a card: no space after a closing dash.
  - High-res files carry the same layer, rendered natively at their size (`youtube4k.py` renders `Brand<Res>` and
    composites it as the mix does). Scan 4: the old script encoded the walk alone and cut the film at the walk's end,
    dropping the end card. Type and vector logos stay crisp at 4K; a raster logo from a website (725 px wide here) is
    upscaled about 2× and reads soft: ask the owner for vectors.
  - *Enforced: project tools (brandcheck, mixvo, youtube4k); vidqa --frames checks the film's length.*
