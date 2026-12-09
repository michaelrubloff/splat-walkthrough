"""The short names Place Shifter accepts and the Morph Lab controls behind them."""
import re


def match_name(value, choices):
    if not isinstance(value, str):
        return None
    def key(name):
        return re.sub(r"[\s_-]+", "", name.casefold())
    wanted = key(value)
    return next((name for name in choices if key(name) == wanted), None)


PATTERNS = {
    "spin": ("twist", "The place twists around the chosen point."),
    "kaleidoscope": ("volumetricKaleidoscope", "Mirrored copies of the room fan out in wedges."),
    "storm": ("curlStorm", "Surfaces swirl like clouds caught in a storm."),
    "mandala": ("orbitTrapMandala", "Colored rings form a repeating mandala."),
    "rose": ("quaternionRose", "Petal shapes bloom across the scan."),
    "crackle": ("worleyCrackleShells", "A web of fine cracks breaks up the surfaces."),
    "mosque tiles": ("wallpaperMosqueHybrid", "Repeating ornamental tiles cover the room."),
    "tunnel": ("polarLogRadialTunnel", "Radial bands draw the eye into a tunnel."),
}
MASKS = {
    "ribbon bloom": "radialRibbonBloom",
    "tunnel weave": "domainTunnelWeave",
    "knots": "recursiveTorusKnots",
    "cells": "cellularPulseField",
    "hex fold": "hexIfs",
    "temple ridges": "ridgedNoiseTemple",
    "crystal mosaic": "crystalMosaic",
    "girih lattice": "breathingGirihLattice",
}
EDGES = ("clean", "fire", "plasma")

# Mirror the curated subset of core/src/morphlab/defaults.ts. The drift test imports its exports.
RAMP = 4
FIELD = dict(radiusMeters=12, frequency=4, displacementMeters=.6, colorIntensity=.65)
SHOWCASE = {
    "twist": dict(axis="y", strengthStart=0, strengthEnd=.12, effectScale=3, influenceRadius=20, falloff=1),
    "volumetricKaleidoscope": dict(instanceCount=3, phaseDegrees=25, mirrorAlternateInstances=True),
}
SCALED_RANGES = dict(effectScale=(.05, 4), phaseDegrees=(-180, 180),
                     displacementMeters=(0, 4.5), colorIntensity=(0, 1))


def settings(mode, strength):
    values = SHOWCASE.get(mode, FIELD).copy()
    factor = {"light": .6, "medium": 1, "strong": 1.5}[strength]
    for field, (low, high) in SCALED_RANGES.items():
        if field in values:
            values[field] = min(high, max(low, values[field] * factor))
    return values
