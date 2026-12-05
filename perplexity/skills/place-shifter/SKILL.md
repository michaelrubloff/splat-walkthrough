---
name: place-shifter
description: Time snow, nightfall, a scan wave, dust, unrolling surfaces, ripples or a doorway to a measured walkthrough.
---

1. Call `how_to("place-shifter")`. Ask which finished walk to edit, which subject matters and what should happen there. Ask for the second PLY if the request includes a doorway.
2. Call `open_project` for the blocked project. Use HyperFrames or Remotion. If the user has only a scan, ask them to block a walk with Walk Director first.
3. Call `walk_moments`. Match the requested moment to a stop. Stop zero is the opening. Write down the subject ID and when the viewer reaches it.
4. Call `list_effects`. Pick the kind and strength that fit the request. Snow falls around the walker and night covers the place. Dust, scan, unroll and ripple can start at a subject. Ask if two subjects or moments fit equally well.
5. Call `submit_effects` with the full sheet. For example, use `{"effects":[{"kind":"snow","when":{"at_stop":1,"after_s":0.5},"where":"walker","strength":"medium","undo_at_stop":2}]}`. Use light, medium or strong. Dissolve, night and snow can undo at a later stop. Leave a moment free of effects for the idle-frame check. If a tool returns a job ID, call `job_status` until it finishes before editing again.
6. For a doorway, call `add_doorway` with `to_scan`, a short `name`, the candidate ID `ring_near` and `open_at_stop`. The walk continues into the second scan. Poll the job and report a route or clearance failure before trying another entrance.
7. Call `check_effects`. Read every failed check and apply its fix to the sheet or doorway. Ask the user when a different subject or shorter route would change the request.
8. Call `render_effect_stills`. Review the measured fraction of pixels changed and the brightness change. The idle frame must match with the glow disabled.
9. Call `look` on a measured still. If the effect obscures the subject, lower its strength and repeat the checks.
10. Call `render_master` after the checks pass. Poll the job. Verify the pop check before delivery.
11. Call `fx_summary`. Give the user the master path and the measured effect timing. Keep the original scans and previous masters.
