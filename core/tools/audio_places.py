"""What each place of THIS FILM sounds like, what its floors are made of, and how loud the rings are: the sound of a
film of several places joined by portals. tools/placesound.py is the engine and knows no place; run both through
tools/audio.py. (A film of one place does not use this file: its sound is tools/audio.py itself.)

PLACEHOLDER. Nothing below is about a real place. So that a new film makes a sound at all, its places take turns
between two EXAMPLES, open air and an enclosed hall. Replace every entry of PLACES with what that place really sounds
like, from what the capture shows (Stage 3; [place-sound], [surface], [reverb], [steps-pitchless]):
  1. its bed: what is running or passing there. Write a function per place; give it things that happen (a vehicle
     passing, a machine starting) as layers of their own, timed against the walk and the rings (PORTALS, interval()).
  2. its floor (SURF) and, if it has walls, its room (how long it rings, how bright).
  3. the levels: the two beds either side of a crossing must differ in spectrum, not only in level, and every ring's
     own sound sits UNDER the beds, or it masks the change of place (the lesson this file exists for).
Then delete the PLACEHOLDER line. Check with tools/bedcheck.py and tools/stepcheck.py; nobody has heard it until a
person listens.
"""
from placesound import *  # noqa: F401,F403

PLACEHOLDER = True   # delete this line once every place below is this film's own
seed(1)              # the film's seed: another number is another take of the same sound

# ------------------------------------------------------------------ levels --
# dBFS before the phone's AGC (its target is the beds' level, so it leaves them about where they are set). A starting
# set: the numbers one film was approved with, to tune by measurement and then by ear.
LEVELS = dict(
    STEP_DB=-9.0,          # a full-strength step's peak
    FIZZ_DB=-24.5,         # an open ring's fizz at full size with the lens in the disc: at or under the beds
    ROAR_DB=-30.0,
    BEHIND_DB=-8.0,        # a ring's sound when it is behind the camera (and low-passed at 1.5 kHz)
    IGN_DB=-9.0,           # the catch as it ignites (times nearness)
    WHOOMP_DB=-8.0,
    RISE_DB=-14.0,         # the closing rise at its top (times nearness)
    SNAP_DB=2.0,           # the snap's peak (times nearness)
    THUMP_DB=-4.0,
    PORTAL_HALL_DB=-8.0,   # a room's return for a ring's sound
    SHUT_HALL_DB=17.0,     # more for the snap and thump: a short burst needs it for its tail to clear the bed
    LEAK_MAX=0.4, LEAK_D=6.0,    # the other place through a ring: LEAK_MAX / (1 + dist / LEAK_D), times r / radius
    NEAR_D=4.0,                  # nearness = 1 / (1 + dist / NEAR_D): 8 dB between the disc and 6 m
    EXCHANGE_S=0.30,       # the two places change over in this long, centered on the crossing
    AGC_TARGET_DB=-26.0,
    PEAK_MAX_DB=-1.0,      # the file is written at these levels; only if its peak passed this would it be scaled down
    # the checks' pass marks
    RING_DROP_DB=10,       # a ring's sound must be this far down once the lens is through it
    CROSSING_DB=10,        # tools/bedcheck.py: some octave band must change this much at a crossing (a film whose
                           # reviewer heard no change measured 2.4 dB; the version that was approved, 13.9)
    SURFACE_RATIO=3,       # tools/stepcheck.py: where the floor changes at a crossing, the brighter floor's steps
                           # must have this many times the duller's spectral centroid
)
OPEN_DB = -24.5       # the open-air example's bed, RMS as the mic keeps it
ENCLOSED_DB = -26.5   # the enclosed example's
ROOM_DB = 11.0        # a room's return for steps: a step is a few ms long, so its tail only clears the bed with far
                      # more return than a real room gives


# ------------------------------------------------------------ example beds --
# The two examples differ in BOTH directions, because a walk can go either way: open air has the top octave that the
# enclosed place lacks (heard on stepping in), and the enclosed place has a low drone that open air lacks (heard on
# stepping out). With the same low end in both, stepping out measured 9.2 dB in its best octave: a FAIL.
def open_air(k):
    """EXAMPLE: open air. Wide, bright, moving: a broad wash with slow swells and air above 6 kHz, over very little
    low end."""
    s = 1000 * (k + 1)
    def wash(i): return unit(filt(sos_lp(2500, 1), filt(sos_hp(300), pink(N, RNG(s + i)))))
    def air(i): return unit(filt(sos_bp(2500, 12000, 1), pink(N, RNG(s + 20 + i))))
    swell = db(2.5 * slow(s + 30, 0.04, 0.2))
    bed = stereo_noise(wash, 0.4) * swell + stereo_noise(air, 0.3) * db(-11) * swell
    return mic_unit(bed) * db(OPEN_DB)


def enclosed(k, top=5000):
    """EXAMPLE: an enclosed, hard place. A low drone (plant running somewhere in the building), ventilation air and a
    little hiss. Dark: nothing above `top` Hz, so open air's brightness is plainly gone."""
    s = 1000 * (k + 1)
    def vent(i): return unit(filt(sos_lp(500, 1), filt(sos_hp(100), pink(N, RNG(s + 40 + i)))))
    def hiss(i): return unit(filt(sos_bp(600, 3000, 1), pink(N, RNG(s + 50 + i))))
    def drone(i): return unit(filt(sos_bp(105, 190, 2), brown(N, RNG(s + 60 + i))))
    bed = (stereo_noise(vent, 0.55) + stereo_noise(hiss, 0.4) * db(-18) + stereo_noise(drone, 0.8) * db(6)) * db(0.5 * slow(s + 70, 0.05, 0.3))
    bed = signal.sosfilt(sos_lp(top), bed, axis=1)
    return mic_unit(bed) * db(ENCLOSED_DB)


# ---------------------------------------------------------------- footsteps --
# Each surface is a contact response: force pulses (the heel's loading, a short knock at first contact, the forefoot)
# into dense noise. heel / knock: the pulses' lengths in seconds; lo60 / mid60 / tick60: how fast the low, mid and
# bright parts die; glo / gmid / gtick: how much of each; top: the response's low-pass; grit: loose grains underfoot.
SURF = {
    # EXAMPLE: asphalt under a rubber sole: a low dry thud, the knock rounded off, a few separate grains at contact
    'asphalt': dict(lvl=0.0, hgain=1.0, heel=(0.0060, 0.0090), knock=(0.0012, 0.0018), kgain=(0.9, 1.2), glo=0.8, lo60=0.050, mid=(300, 1300),
                    mid60=0.028, tick60=0.006, gmid=0.9, gtick=0.10, top=3000, grit=0.09),
    # EXAMPLE: ceramic tile on a slab: a hard, very short contact: a bright tick over almost no body
    'tile':    dict(lvl=-1.5, hgain=0.1, heel=(0.0040, 0.0060), knock=(0.00015, 0.00028), kgain=(3.5, 4.5), glo=0.06, lo60=0.030, mid=(1400, 5000),
                    mid60=0.014, tick60=0.007, gmid=0.9, gtick=2.2, top=11000, grit=0.0),
}

# ----------------------------------------------------------------- acoustics --
# EXAMPLE: a hard hall, tiled or plastered: the highs last as long as the lows (about 1.5 s), dense early returns from
# the near wall and the ceiling. Open air has no response at all (acoustic=None).
ROOM = dict(rt_lo=1.50, rt_hi=1.52, length=3.0, burst_lp=6000, hi_gain=0.85,
            early=[(0.009, 0.11), (0.015, 0.09), (0.023, 0.075), (0.034, 0.055), (0.052, 0.04)])

# ------------------------------------------------------------------ places --
# One entry per place of src/scene.json, by name:
#   sound     a function returning {layer name: array (2, N)}: the place's bed first, then anything that happens there
#   surface   a name in SURF, or a function of a step ({t, x, z, y, foot, strength}) returning one
#   acoustic  None for open air, or dict(ir=..., top=the return's low-pass in Hz, return_db=..., rt60=(lo, hi) seconds
#             that its 1 kHz decay must fall in, or leave rt60 out)
# PLACEHOLDER: the places take turns between the two examples, whatever they are.
PLACES = {}
for _k, _name in enumerate(NAMES):
    if _k % 2 == 0:
        PLACES[_name] = dict(sound=lambda k=_k, n=_name: {f'{n} bed': open_air(k)}, surface='asphalt', acoustic=None)
    else:
        PLACES[_name] = dict(sound=lambda k=_k, n=_name: {f'{n} bed': enclosed(k)}, surface='tile',
                             acoustic=dict(ir=ROOM, top=5500, return_db=ROOM_DB))

if globals().get('PLACEHOLDER'):
    print('WARNING: tools/audio_places.py is still the starter\'s placeholder: every place sounds like an example, '
          'not like itself. Write each place\'s own sound, then delete the PLACEHOLDER line.')
render(PLACES, SURF, LEVELS)
