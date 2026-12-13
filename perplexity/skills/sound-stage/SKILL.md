---
name: sound-stage
description: Add measured local narration, subtitles, footsteps and room sound to a finished walkthrough.
---

Change the project only through these tools. If a check fails and no tool fixes it, stop and tell the user what failed.

1. Call `open_project` with the name of the finished walk. If it is unknown, call `list_projects` and ask the user which film to sound. Sound Stage needs its master and exported timeline.
2. Call `walk_moments`. Read subsequent pages. Mark the stops and looks where a voice would help. Ask what the user wants viewers to learn and which facts they want included. Use only the facts they supply. Ask once for approval of the narration. For a sound-only film, go to step 6.
3. Call `submit_script` with the approved text. Give each line `start_s`, `end_s` and `text`, and choose the Kokoro `voice` (default `af_heart`). Leave at least 0.25 seconds between windows and at most 2.6 words per second in each window. If the tool lists a line number and budget, shorten or move that line and resubmit. Include a word in the optional `names` list only when the user confirms that the proper name is spoken correctly.
4. Call `speak_script` to synthesize the local voice.
5. Call `job_status` with the returned ID until it finishes. On a Whisper mismatch, read which line differed, revise its wording with the user if it changes meaning, then repeat from step 3.
6. Call `floor_under_steps` for the colours under the footsteps. Colour alone can be ambiguous. Ask the user about floor materials and the room's size, surfaces and acoustics when the scan does not establish them.
7. Call `submit_sound_sheet`. Give a `surfaces` list with the first `from_s` at zero and a new item at each material change. Use carpet, carpet_stair, wood, tile or asphalt, or a surface supplied by the project's own audio tool. Choose small-soft, small-hard, large-hard, hall or outdoor for `room`.
8. Call `build_bed`.
9. Call `job_status` until done. Read the step and silence measurements. On FAIL, apply the suggested correction and rebuild.
10. Call `mix`. For a sound-only film pass `narration` false, so narration saved by an earlier run is left out.
11. Call `job_status` until done. Read the checks for the full-size mix and share copy. On FAIL, follow the fix and rerun the affected step. If the same check fails twice, give the measured result to the user before trying again.
12. Call `sound_summary` and give the user the file paths. For a narrated film, point out the clean mix, the burned-in copy and the SRT. For a bed-only film, give the full mix and share copy.
