---
name: place-shifter
description: Time snow, nightfall, waves or a Morph Lab pattern to a walk. Enter a second scan through a ring or a moving mask.
---

1. Call `how_to("place-shifter")`. Ask which finished walk to edit, which subject matters and what should happen there. Ask for the second PLY if the request includes a doorway.
2. Call `open_project` for the blocked project. Use HyperFrames or Remotion. If the user has only a scan, ask them to block a walk with Walk Director first.
3. Call `walk_moments`. Match the requested moment to a stop. Stop zero is the opening. Write down the subject ID and when the viewer reaches it.
4. Call `list_effects`. Pick the kind and strength that fit the request. Snow falls around the walker and night covers the place. Dust, scan, unroll and ripple can start at a subject. For a pattern, match what the user wants to see to one name under `pattern_looks`. Ask if two subjects or moments fit equally well.
5. Build one sheet. For snow, use `{"effects":[{"kind":"snow","when":{"at_stop":1,"after_s":0.5},"where":"walker","strength":"medium","undo_at_stop":2}]}`. Choose light, medium or strong. Dissolve, night, snow and patterns can undo at a later stop. Leave a moment free for the idle-frame check.
6. For a pattern, use a subject ID from this walk or `walker`. For example, `{"effects":[{"kind":"pattern","look":"storm","when":{"at_stop":1},"where":"c3","strength":"light","undo_at_stop":2}]}`. Leave out `undo_at_stop` to hold the look. Call `submit_effects` with the full sheet. Whenever a tool returns a job ID, poll `job_status` until it finishes.
7. For a doorway, call `add_doorway` with the second scan’s full path, a short name, the near subject ID and the stop. Use `ring` to walk through a ring. For a morph alone, skip the sheet and choose a mask and edge from `list_effects`. For example, `{"portal":{"to_scan":"C:/scans/studio.ply","name":"studio","ring_near":"c3","open_at_stop":2,"style":"morph","mask":"ribbon bloom","edge":"fire"}}`. The server times the sweep to the pause and finds clear floor to walk on. Poll the job and report a route or clearance failure before trying another entrance.
8. Call `check_effects`. Read every failed check and apply its fix to the sheet or doorway. Ask the user when a different subject or shorter route would change the request.
9. Call `render_effect_stills`. Review the measured fraction of pixels changed and the brightness change. The idle frame must match with the glow disabled.
10. Call `look` on a measured still. If the effect obscures the subject, lower its strength and repeat the checks.
11. Call `render_master` after the checks pass. Poll the job. Verify the pop check before delivery.
12. Call `fx_summary`. Give the user the master path and the measured effect timing. Keep the original scans and previous masters.
