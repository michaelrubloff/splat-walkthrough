# Stage 3: Voiceover, sound bed and subtitles (gate: the user approves the sound)

Part of the splat-walkthrough process. `SKILL.md` has the gates, "Working habits" and "Rules that don't bend";
this page has the steps of Stage 3. It is read when that stage begins.

Gates (as in `SKILL.md`):
- Send the script as a document the user can comment on; the user approves the text before any synthesis.
- Send the share copy with burned-in subtitles, plus the `.srt`, for the user to approve the sound.

## Steps
- **Script:** a document the user can open and comment on (a shared doc, or a Markdown file), with every claim
  sourced `[script-sources]`. Send its link or path; the user approves the text before any synthesis. Write it to
  be spoken, each line on its moment (`story.md` 7–8).
- **Voice:** `tools/vo_eleven.py` (audition, then synth). Whisper-check every take `[whisper]`. Check any line
  the user flags with `accent.py` `[accent]`.
- **Bed:** `tools/audio.py` for floor surfaces, footsteps and acoustics. Check it with `stepcheck.py` (for a walk, not
  a glide) and `bedcheck.py` `[steps-pitchless]` `[surface]` `[reverb]`.
- **Effects:** if the film has any, ask whether they should be heard: `SOUNDS` in `src/blocking.ts` (`guide-effects.md`
  "Sound"). `--sound-only` on either mixer makes a mix to listen to before there is a master.
- **Mix and subtitles:** `tools/mixvo.py`, `subs.py`, then `mixcheck.py` `[dead-air]` `[sidechain-tail]`.
- Send the share copy with burned-in subtitles, plus the `.srt`. Update `STATE.md` when the script is approved, and
  with every sound version sent.
- **A film with no voice** (the bed is the whole soundtrack): `tools/mixbed.py --master out/<name>_master_v<N>.mp4
  --out <name>_v<N>` sets the loudness (-20 LUFS) and makes the 1080p delivery and the share copy; no script, voice or
  subtitles. Its high-res file is the clean one only.

## Before you send (from the earlier stages)
- When you send or name files, say which is which: the master is the full-quality film to keep and edit from; the
  share copy is the same film compressed under 30 MiB, for review only.
- A project made before this tool existed has no `tools/shotqa.py`: copy it from `<skill>/core/tools/`.
- People frozen in the capture who may not appear: the check before every send projects them into every frame; a
  contact sheet is not that check `[frozen-people]` (`lessons/walk.md` has the method).
