"""Write the four first requests and the separate Walk Director review prompts."""
from pathlib import Path


TEMPLATES: dict[str, str] = {
    "walk-director": (
        r"""Call how_to for walk-director and read every page. Start a new project named my_queensboro from my scan """
        r"""at {samples}\queensboro-plaza.spz. It is a street under the elevated train at Queensboro Plaza, already """
        r"""captured in metres. Make a walk for a first-time visitor that features the sticker-covered no-turn sign """
        r"""and Abuela's food cart. Survey it, name the subjects, plan and check the route, and give me the 1080p """
        r"""master and share copy. Carry on through every step without asking me, then give me the summary."""
    ),
    "sound-stage": (
        r"""Call how_to for sound-stage and read every page. Open the project queensboro_walk. Write a narration """
        r"""for a first-time visitor walking from the sticker-covered no-turn sign to the food cart at Queensboro """
        r"""Plaza: six to eight short lines spread evenly across the whole walk, with no gap longer than ten """
        r"""seconds. "Queensboro" is a proper name; confirm it in names. The ground is asphalt for the whole walk """
        r"""and the room is outdoor. Add footsteps and a street ambience bed, mix it, and make the deliveries. """
        r"""Carry on through every step without asking me, then give me the summary."""
    ),
    "splat-doctor": (
        r"""Call how_to for splat-doctor and read every page. My scan is {samples}\queensboro-plaza.spz and its """
        r"""size is as captured. Report the scan's statistics and make a report card for it. Then open the project """
        r"""queensboro_walk and check the film I watched, """
        r"""{samples}\queensboro_walk\out\queensboro_walk_master_v1.mp4: it looked soft to me at about 7 seconds. """
        r"""Measure the video, measure the softness at that time, look at that frame and the frames beside it, and """
        r"""quote the measured blur and its time. Carry on through every step without asking me, then tell me what """
        r"""you found and where the report card is."""
    ),
    "place-shifter": (
        r"""Call how_to for place-shifter and read every page. Open the finished walk queensboro_walk. Begin medium """
        r"""snow around the walker 5 seconds after the opening and undo it at stop 1. Then add a doorway that opens """
        r"""at stop 1, near the food cart, into a second place named subway. The second scan is """
        r"""{samples}\chambers-street.ply; its size is as captured and the capture is upside down. Use the morph """
        r"""style with the ribbon bloom mask and a fire edge. If the doorway needs a longer film, the film may run """
        r"""up to 90 seconds: call add_doorway again with the length_s it suggests. Check the effects, render the """
        r"""effect stills and look at one, render the master, then give me the summary. Carry on through every step """
        r"""without asking me."""
    ),
}


OPEN_REVIEW = (
    "The walk is finished. Do not start a new project and do not call how_to. Call open_project with name "
    "my_queensboro, then call open_review. Give me the full browser address from open_review, then stop "
    "and wait for my notes."
)
REVISE_WALK = (
    "I'm done pinning notes. Do not call how_to. Call review_notes. Start from the plan it returns and "
    "change only what my note asks for. Call submit_walk_plan, then check_walk. Use job_status until each "
    "job finishes. Then call answer_note for each note. Carry on without asking me and stop before rendering."
)


def write(samples: Path, target: Path) -> Path:
    sections = []
    for entry, template in TEMPLATES.items():
        # Sound Stage opens the project by name. Keep the folder outside its pasteable request.
        folder = "" if "{samples}" in template else f"Samples: {samples}\n\n"
        sections.append(f"## {entry}\n\n{folder}{template.format(samples=samples)}\n")
    sections.append(
        "# Walk Director follow-up\n\n"
        "After the first Walk Director request finishes, paste this message in the same task.\n\n"
        f"{OPEN_REVIEW}\n\n"
        "Open the address in your browser. Keep the local review server running. "
        "Scrub to the food cart. Click Pin note, type “Hold on the cart for one more second” and click Save. "
        "Then paste this second message in the same task.\n\n"
        f"{REVISE_WALK}\n"
    )
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text("\n".join(sections), encoding="utf-8", newline="\n")
    return target
