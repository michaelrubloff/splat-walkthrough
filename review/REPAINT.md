# Repaint in Review

Use **Repaint** in the Review toolbar for a local color study. A study file contains images of a place. Keep it private unless you have permission to share them. Opening and editing the file stays in the tab.

## Start with the inventory

Run from a surveyed project with the object tools and measured inventory. Replace the example IDs with those listed for the project. Choose a fresh filename in the project folder.

```powershell
python -I tools/objects.py list
python -I tools/objects_repaint.py column wall --out finishes.repaint
```

The exporter checks the scan and room frame against the inventory, rejects stale entries and missing shapes, and projects measured objects from their saved survey cameras. Existing files remain intact. A camera must contain at least one pixel with majority visibility. The standard exporter uses the survey grid of 320 × 180 sample cells and direct color. Up to 12 objects and 32 views fit into one study, capped at 64 MiB. Each view is fixed. No model download, 3D editing, shot approval or scan export is involved.

## Paint and inspect

1. Choose **Open study** and pick the `.repaint` file. Type a name, synonym or station and object together. The search uses inventory words. Resolve an ambiguous match in the object list. Clicking an object works where its visible coverage is at least 50%. Each page displays one object at a time.
2. Switch between **Original**, **Mask** and **Paint**. Compare more than one angle before choosing a color. The chosen finish follows the angle and object changes until you reset.
3. A swatch or custom color sets the hue. **Color strength** blends with the old finish. **Brightness** changes selected luma. **Protect highlights** reduces the change on bright surfaces. **Edge cleanup** suppresses tint on low-coverage pixels and tiny disconnected islands. At maximum cleanup the effect starts above 12% coverage and reaches full intensity at 50% on continuous surfaces. Turn cleanup down to check for lost detail.
4. **Check** marks possible remnants of the original color in groups of eight pixels or more. Red marks the inside of the mask. Amber marks nearby surfaces up to four pixels outside it. The largest interior patch appears as an unmarked crop. **Check all angles** inspects every view of the current object. Select a result to jump to that angle. Neutral surfaces, similar old and new colors and nearby materials can mislead the check.
5. **Save look** records only the settings, object ID and mask identity. **Load look** rejects a different selection. **Reset** restores the original view and initial controls. **Save study** writes a local copy of the input study. Color choices are stored separately in the look.

## Apply the finish to a moving camera

This experimental path takes one measured inventory object per look. Rebuild the study with the same scene, survey and inventory you plan to render. To leave a notice or handrail alone, measure it as its own object in this place first. Use its ID after `--protect`. Repeat that option for each exclusion. Omit it when there is nothing to protect. Add `--tones` to separate five brightness ranges before projection. This takes longer and gives the preview more detail in areas with contrasting shadows and highlights.

```powershell
python -I tools/objects_repaint.py column --protect notice --protect rail --tones --out column.repaint
```

Open the study in Repaint. Check multiple angles with **Edge cleanup** at zero. That slider works in fixed views only. For moving shots the renderer keeps the same selected splats as the camera moves, including areas that start hidden. If color spills onto a detail, correct the inventory shapes and export a new study. **Save look** downloads a preset. Save that file as `column-look.json` in the project folder. Convert the preset into a project look using the same object and protections.

```powershell
python -I tools/objects_repaint.py column --protect notice --protect rail --finish column-look.json --out src/looks/copper.json
node scripts/export-look.mts copper --inspect
node scripts/export-track.mts --look copper --out tools/out/copper-track.json
```

Open the project's Looks list in Review and choose **copper**. Check the actual moving view, especially edges, occlusion, lighting and signs. Use a plain look for a clean comparison. Changing the finish gives Review and the renderer a different cache identity. Use fresh metering for the new look. Keep all settings and the PLY together when moving this project.

The exporter checks the saved mask, matches survey rows back through the opacity filter and binds sorted source indices to a specific PLY. The loader checks the binding and all file chunks. If validation fails, rebuild the survey cache and inventory for that exact scan and repeat the study. Never copy row numbers from a different scan, filtered point cache or preview. Project looks contain selection data and digests. Keep them private.

Use an uncompressed, little-endian float Gaussian PLY with rotation, scale, opacity and DC color. The limits are 100,000 selected splats, an 8 KiB preset and a 1 MiB project look. The renderer changes DC color before view-dependent lighting. It leaves the PLY, opacity, position, size and orientation untouched. Changing exposure or glow can still affect the rest of the picture. Use the Radix rendering path. Snapshot and splat exports cannot bake this finish, and PlayCanvas is outside this workflow.

## How the preview works

A version 1 `splat-repaint` study contains objects with an ID, name, place, keywords, mask digest and named views. Each opaque RGB PNG packs three equal-width planes side by side, each the size declared in the view. The planes hold the original composite, the selected contribution after all occlusion, and the visible weight repeated in RGB. With `--tones`, five further rows hold the selected contributions and weights by brightness. The encoder in `core/tools/objects_repaint.py` also accepts these arrays from a calibrated projection. The paint operation divides each premultiplied color by its weight, replaces chroma at the selected luma, and adds the weighted color difference back to the original. Occluders retain their own contribution. Values are 8-bit. The result is an interactive approximation in each view, with no view-dependent lighting or automatic changes to a production renderer.
