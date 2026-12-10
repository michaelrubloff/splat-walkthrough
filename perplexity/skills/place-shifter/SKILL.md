---
name: place-shifter
description: Time snow, nightfall, waves or a Morph Lab pattern to a walk. Enter a second scan through a ring or a moving mask.
---

Change the project only through these tools. If a check fails and no tool fixes it, stop and tell the user what failed.

1. Call `how_to("place-shifter")`. Ask which finished walk to edit, which subject matters and what should happen there. Ask for the second PLY if the request includes a doorway.
2. Call `open_project` for the blocked project. Use HyperFrames or Remotion. If the user has only a scan, ask them to block a walk with Walk Director first.
3. Call `walk_moments`. Match the requested moment to a stop. Stop zero is the opening. Write down the subject ID and when the viewer reaches it.
4. Call `list_effects`. Pick the kind and strength that fit the request. Snow falls around the walker and night covers the place. Dust, scan, unroll and ripple can start at a subject. For a pattern, match what the user wants to see to one name under `pattern_looks`. Ask if two subjects or moments fit equally well.
5. For a pattern, choose its `look` and center it on a subject ID or `walker`. For example, `{"sheet":{"effects":[{"kind":"pattern","look":"storm","when":{"at_stop":1},"where":"c3","strength":"light","undo_at_stop":2}]}}`. Leave out `undo_at_stop` to hold the look.
6. For every kind of sheet effect, call `submit_effects` with the full sheet and poll `job_status` until it finishes. For snow, use `{"sheet":{"effects":[{"kind":"snow","when":{"at_stop":1,"after_s":0.5},"where":"walker","strength":"medium","undo_at_stop":2}]}}`. Choose light, medium or strong. Dissolve, night, snow and patterns can undo at a later stop. Leave a moment free for the idle-frame check.
7. Before calling `add_doorway`, ask the user how to size the second place. Set `to_ceiling_height_m` for a measured ceiling height or `to_longest_wall_m` for a measured longest wall, in metres. For a scan already in metres, such as a phone-app capture, use `to_size` set to `as captured`. Use `to_size` set to `assume 2.6 m ceiling` only if the user chooses that estimate. Supply exactly one size choice. Set `to_scan` to the second PLY's full path, `name` to a short place name, `ring_near` to the near subject ID and `open_at_stop` to the stop. Supply `to_up_axis` only if the up direction is known (x, y or z). Use `to_upside_down: true` if the second capture looks upside down, or `to_upside_down: false` if a survey turned an upright capture upside down. Use `style` ring (default) or morph. A morph needs a `mask` and can take an `edge` from `list_effects`. For example, `{"portal":{"to_scan":"C:/scans/studio.ply","name":"studio","ring_near":"c3","open_at_stop":2,"style":"morph","mask":"ribbon bloom","edge":"fire","to_size":"as captured"}}`. A morph alone needs no sheet. Poll `job_status` and report the size, landing distance, sweep time and any pause extended for the sweep.
8. Call `check_effects`. Read every failed check and apply its fix to the sheet or doorway. Ask the user when a different subject or shorter route would change the request.
9. Call `render_effect_stills`. Review the measured fraction of pixels changed and the brightness change. The idle frame must match with the glow disabled.
10. Call `look` on a measured still. If the effect obscures the subject, lower its strength and repeat the checks.
11. Call `render_master` after the checks pass. Poll the job. Verify the pop check before delivery.
12. Call `fx_summary`. Give the user the master path and the measured effect timing. Keep the original scans and previous masters.
