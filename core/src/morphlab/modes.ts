// From Morph Lab by VibrantNebula (MIT), src/fractal/effectRegistry.ts at bed7393
//
// MIT License
//
// Copyright (c) 2026 Morph Lab contributors
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES, OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

// Shader numbers are saved IDs. The two kaleidoscopes share the off branch in the displacement shader.
export const PATTERN_MODES = {
  off: 0,
  screenKaleidoscope: 0,
  volumetricKaleidoscope: 0,
  twist: 1,
  fractalBreathing: 4,
  squareKaleidoscopicIfs: 5,
  hexKaleidoscopicIfs: 6,
  fractalTruchetMaze: 7,
  periodicDomainWarpedTessellation: 8,
  polarLogRadialTunnel: 9,
  flowerOfLifeLattice: 10,
  sierpinskiMirrorMandala: 11,
  apollonianCirclePackingTessellation: 12,
  kochSnowflakeHexTiling: 13,
  recursiveSquareTempleTessellation: 14,
  apollonianFlowerOfLife: 15,
  breathingOvalNet: 16,
  radialBloomTunnel: 17,
  flowingRibbonLattice: 18,
  ornamentalCarpetWarp: 19,
  geometricGlyphCathedral: 20,
  radialRibbonCarpetHybrid: 21,
  girihDecagon: 22,
  girihPentagon: 23,
  girihRhombus: 24,
  girihBowTie: 25,
  girihElongatedHexagon: 26,
  girihTileSet: 27,
  wallpaperP4m: 28,
  wallpaperP6m: 29,
  wallpaperPmm: 30,
  wallpaperCmm: 31,
  wallpaperP4g: 32,
  wallpaperP3m1: 33,
  wallpaperMosqueHybrid: 34,
  arabicStarEight: 35,
  arabicStarTen: 36,
  arabicStarTwelve: 37,
  arabicStarSixteen: 38,
  arabicRosetteCeiling: 39,
  // 40..42 are intentionally unassigned. Never compact ids that may exist in saved settings.
  mandelbulbBloom: 43,
  mengerTunnel: 44,
  juliaOrbitWeb: 45,
  kleinBottleFlow: 46,
  hypercubeLattice: 47,
  strangeAttractorFog: 48,
  lyapunovGarden: 49,
  voronoiNebula: 50,
  ridgedNoiseTemple: 51,
  curlStorm: 52,
  quaternionRose: 53,
  recursiveTorusKnots: 54,
  perlinMarbleVeins: 55,
  cellularPulseField: 56,
  interferenceMoire: 57,
  phyllotaxisVortex: 58,
  cantorDustVeil: 59,
  dragonCurveLattice: 60,
  lissajousKnotField: 61,
  reactionDiffusionSkin: 62,
  worleyCrackleShells: 63,
  simplexAurora: 64,
  logarithmicShellCascade: 65,
  kaleidoNoiseCathedral: 66,
  orbitTrapMandala: 67,
  displacementReveal: 68,
} as const;
export type PatternMode = keyof typeof PATTERN_MODES;

export const MASK_MODES = {
  radial: 0,
  squareIfs: 1,
  hexIfs: 2,
  truchetMaze: 3,
  domainWarp: 4,
  flowerOfLife: 5,
  chrysanthemumTunnel: 6,
  serpentLattice: 7,
  girihTiles: 8,
  breathingGrid: 9,
  fractalVortex: 10,
  crystalMosaic: 11,
  recursiveEye: 12,
  fractalCircuit: 13,
  recursiveLightning: 14,
  recursiveRosette: 15,
  domainMelt: 16,
  sacredSpiral: 17,
  stainedGlassWeb: 18,
  dendriteBloom: 19,
  arabicStarEight: 20,
  arabicStarTen: 21,
  arabicStarTwelve: 22,
  arabicStarSixteen: 23,
  arabicRosetteCeiling: 24,
  mandelbulbBloom: 25,
  mengerTunnel: 26,
  juliaOrbitWeb: 27,
  kleinBottleFlow: 28,
  hypercubeLattice: 29,
  strangeAttractorFog: 30,
  lyapunovGarden: 31,
  voronoiNebula: 32,
  ridgedNoiseTemple: 33,
  curlStorm: 34,
  quaternionRose: 35,
  recursiveTorusKnots: 36,
  perlinMarbleVeins: 37,
  cellularPulseField: 38,
  interferenceMoire: 39,
  phyllotaxisVortex: 40,
  cantorDustVeil: 41,
  dragonCurveLattice: 42,
  lissajousKnotField: 43,
  reactionDiffusionSkin: 44,
  worleyCrackleShells: 45,
  simplexAurora: 46,
  logarithmicShellCascade: 47,
  kaleidoNoiseCathedral: 48,
  orbitTrapMandala: 49,
  braidedRibbonTunnel: 50,
  radialRibbonBloom: 51,
  ribbonPortalBloom: 52,
  domainRibbonCurl: 53,
  ribbonRosetteField: 54,
  latticeVortexCurtain: 55,
  breathingGirihLattice: 56,
  girihBloomTunnel: 57,
  girihWaveCascade: 58,
  spiralGirihCurtain: 59,
  domainTunnelWeave: 60,
  echoingRosetteTunnel: 61,
  foldedSilkGrid: 62,
  doubleHelixLattice: 63,
  moebiusBloomLattice: 64,
  breathingKleinGrid: 65,
  auroraRibbonVeil: 66,
  cellularRibbonBloom: 67,
  kleinRibbonBloom: 68,
  harmonicKleinBloom: 69,
} as const;
export type MaskMode = keyof typeof MASK_MODES;
export type MorphStyle = "clean" | "fire" | "plasma";

// Field choices for displacementReveal, including the four names used by its picker.
const revealAliases = {
  domainWarp: PATTERN_MODES.periodicDomainWarpedTessellation,
  girihTiles: PATTERN_MODES.girihDecagon,
  radialBloom: PATTERN_MODES.radialBloomTunnel,
  ribbonLattice: PATTERN_MODES.flowingRibbonLattice,
} as const;
export type RevealPattern = keyof typeof revealAliases | Exclude<PatternMode,
  "off" | "screenKaleidoscope" | "volumetricKaleidoscope" | "twist" | "fractalBreathing" | "displacementReveal">;
export const REVEAL_FIELDS = {
  ...Object.fromEntries(Object.entries(PATTERN_MODES).filter(([, mode]) => mode >= 5 && mode <= 67)),
  ...revealAliases,
} as Record<RevealPattern, number>;

type Family = "deep-fractal" | "domain-warp" | "folded-ifs" | "girih" | "noise" | "radial-polar" | "ribbon" | "tiling" | "wallpaper";

// Apply the registry's family rule to every id, including the modes outside its fractal contracts.
function inferFamily(id: string): Family {
  const lower = id.toLowerCase();
  if (lower.includes("ribbon") || lower.includes("silk") || lower.includes("helix")) {
    return "ribbon";
  }
  if (lower.includes("girih") || lower.includes("arabic") || lower.includes("rosette")) {
    return "girih";
  }
  if (lower.includes("wallpaper")) return "wallpaper";
  if (lower.includes("domain") || lower.includes("melt") || lower.includes("curl")) {
    return "domain-warp";
  }
  if (lower.includes("radial") || lower.includes("tunnel") || lower.includes("vortex")) {
    return "radial-polar";
  }
  if (lower.includes("noise") || lower.includes("worley") || lower.includes("voronoi")) {
    return "noise";
  }
  if (lower.includes("ifs") || lower.includes("kaleido") || lower.includes("fold")) {
    return "folded-ifs";
  }
  if (lower.includes("tile") || lower.includes("tessellation") || lower.includes("truchet")) {
    return "tiling";
  }
  return "deep-fractal";
}

function families<Id extends string>(modes: Record<Id, number>): Record<Id, Family> {
  return Object.fromEntries(Object.keys(modes).map(id => [id, inferFamily(id)])) as Record<Id, Family>;
}

export const PATTERN_FAMILY = families(PATTERN_MODES);
export const MASK_FAMILY = families(MASK_MODES);

// Display names from src/ui/desktop/SplatEffectsPanel.tsx and MorphEffectsPanel.tsx at the same revision.
export const PATTERN_LABEL: Record<PatternMode, string> = {
  off: "Off",
  screenKaleidoscope: "2D Kaleidoscope",
  volumetricKaleidoscope: "3DGS-Aware Kaleidoscope",
  twist: "Volumetric Twist",
  fractalBreathing: "Fractal Breathing",
  squareKaleidoscopicIfs: "Square Tiled Kaleidoscopic IFS",
  hexKaleidoscopicIfs: "Hex Tiled Kaleidoscopic IFS",
  fractalTruchetMaze: "Geary Tiles Reveal / Truchet Maze",
  periodicDomainWarpedTessellation: "Periodic Domain Warped Tessellation",
  polarLogRadialTunnel: "Polar / Log Radial Tunnel",
  flowerOfLifeLattice: "Recursive Flower of Life Lattice",
  sierpinskiMirrorMandala: "Sierpinski Mirror Mandala",
  apollonianCirclePackingTessellation: "Apollonian Circle Packing Tessellation",
  kochSnowflakeHexTiling: "Koch Snowflake Hex Tiling",
  recursiveSquareTempleTessellation: "Recursive Square Temple Tessellation",
  apollonianFlowerOfLife: "Apollonian Flower of Life",
  breathingOvalNet: "Breathing Oval Net",
  radialBloomTunnel: "Radial Bloom Tunnel",
  flowingRibbonLattice: "Flowing Ribbon Lattice",
  ornamentalCarpetWarp: "Ornamental Carpet Warp",
  geometricGlyphCathedral: "Geometric Glyph Cathedral",
  radialRibbonCarpetHybrid: "Radial Ribbon Carpet Hybrid",
  girihDecagon: "Girih Decagon",
  girihPentagon: "Girih Pentagon",
  girihRhombus: "Girih Rhombus",
  girihBowTie: "Girih Bow Tie",
  girihElongatedHexagon: "Girih Elongated Hexagon",
  girihTileSet: "Girih Tile Set",
  wallpaperP4m: "Wallpaper p4m",
  wallpaperP6m: "Wallpaper p6m",
  wallpaperPmm: "Wallpaper pmm",
  wallpaperCmm: "Wallpaper cmm",
  wallpaperP4g: "Wallpaper p4g",
  wallpaperP3m1: "Wallpaper p3m1",
  wallpaperMosqueHybrid: "Wallpaper Mosque Hybrid",
  arabicStarEight: "Arabic 8 Point Star",
  arabicStarTen: "Arabic 10 Point Star",
  arabicStarTwelve: "Arabic 12 Point Star",
  arabicStarSixteen: "Arabic 16 Point Star",
  arabicRosetteCeiling: "Arabic Rosette Ceiling",
  mandelbulbBloom: "Mandelbulb Bloom",
  mengerTunnel: "Menger Tunnel",
  juliaOrbitWeb: "Julia Orbit Web",
  kleinBottleFlow: "Klein Bottle Flow",
  hypercubeLattice: "Hypercube Lattice",
  strangeAttractorFog: "Strange Attractor Field",
  lyapunovGarden: "Lyapunov Garden",
  voronoiNebula: "Voronoi Nebula",
  ridgedNoiseTemple: "Ridged Noise Temple",
  curlStorm: "Curl Storm",
  quaternionRose: "Quaternion Rose",
  recursiveTorusKnots: "Recursive Torus Knots",
  perlinMarbleVeins: "Perlin Marble Veins",
  cellularPulseField: "Cellular Pulse Field",
  interferenceMoire: "Interference Moire",
  phyllotaxisVortex: "Phyllotaxis Vortex",
  cantorDustVeil: "Cantor Dust Veil",
  dragonCurveLattice: "Dragon Curve Lattice",
  lissajousKnotField: "Lissajous Knot Field",
  reactionDiffusionSkin: "Reaction Diffusion Skin",
  worleyCrackleShells: "Worley Crackle Shells",
  simplexAurora: "Simplex Aurora",
  logarithmicShellCascade: "Logarithmic Shell Cascade",
  kaleidoNoiseCathedral: "Kaleido Noise Cathedral",
  orbitTrapMandala: "Orbit Trap Mandala",
  displacementReveal: "Displacement Reveal",
};

export const MASK_LABEL: Record<MaskMode, string> = {
  radial: "Radial Reveal",
  squareIfs: "Square IFS Reveal",
  hexIfs: "Hex IFS Reveal",
  truchetMaze: "Truchet Maze Reveal",
  domainWarp: "Domain Warp Reveal",
  flowerOfLife: "Flower of Life Reveal",
  chrysanthemumTunnel: "Radial Bloom Tunnel Reveal",
  serpentLattice: "Ribbon Lattice Reveal",
  girihTiles: "Girih Tiles Reveal",
  breathingGrid: "Breathing Grid Reveal",
  fractalVortex: "Fractal Vortex Reveal",
  crystalMosaic: "Crystal Mosaic Reveal",
  recursiveEye: "Recursive Oval Reveal",
  fractalCircuit: "Fractal Circuit Reveal",
  recursiveLightning: "Recursive Lightning Reveal",
  recursiveRosette: "Recursive Rosette Reveal",
  domainMelt: "Domain Melt Reveal",
  sacredSpiral: "Sacred Spiral Reveal",
  stainedGlassWeb: "Stained Glass Web Reveal",
  dendriteBloom: "Dendrite Bloom Reveal",
  arabicStarEight: "Arabic 8 Point Star Reveal",
  arabicStarTen: "Arabic 10 Point Star Reveal",
  arabicStarTwelve: "Arabic 12 Point Star Reveal",
  arabicStarSixteen: "Arabic 16 Point Star Reveal",
  arabicRosetteCeiling: "Arabic Rosette Ceiling Reveal",
  mandelbulbBloom: "Mandelbulb Bloom Reveal",
  mengerTunnel: "Menger Tunnel Reveal",
  juliaOrbitWeb: "Julia Orbit Web Reveal",
  kleinBottleFlow: "Klein Bottle Flow Reveal",
  hypercubeLattice: "Hypercube Lattice Reveal",
  strangeAttractorFog: "Strange Attractor Reveal",
  lyapunovGarden: "Lyapunov Garden Reveal",
  voronoiNebula: "Voronoi Nebula Reveal",
  ridgedNoiseTemple: "Ridged Noise Temple Reveal",
  curlStorm: "Curl Storm Reveal",
  quaternionRose: "Quaternion Rose Reveal",
  recursiveTorusKnots: "Recursive Torus Knots Reveal",
  perlinMarbleVeins: "Perlin Marble Veins Reveal",
  cellularPulseField: "Cellular Pulse Field Reveal",
  interferenceMoire: "Interference Moire Reveal",
  phyllotaxisVortex: "Phyllotaxis Vortex Reveal",
  cantorDustVeil: "Cantor Dust Veil Reveal",
  dragonCurveLattice: "Dragon Curve Lattice Reveal",
  lissajousKnotField: "Lissajous Knot Field Reveal",
  reactionDiffusionSkin: "Reaction Diffusion Skin Reveal",
  worleyCrackleShells: "Worley Crackle Shells Reveal",
  simplexAurora: "Simplex Aurora Reveal",
  logarithmicShellCascade: "Logarithmic Shell Cascade Reveal",
  kaleidoNoiseCathedral: "Kaleido Noise Cathedral Reveal",
  orbitTrapMandala: "Orbit Trap Mandala Reveal",
  braidedRibbonTunnel: "Braided Ribbon Tunnel Reveal",
  radialRibbonBloom: "Radial Ribbon Bloom Reveal",
  ribbonPortalBloom: "Ribbon Portal Bloom Reveal",
  domainRibbonCurl: "Domain Ribbon Curl Reveal",
  ribbonRosetteField: "Ribbon Rosette Field Reveal",
  latticeVortexCurtain: "Lattice Vortex Curtain Reveal",
  breathingGirihLattice: "Breathing Girih Lattice Reveal",
  girihBloomTunnel: "Girih Bloom Tunnel Reveal",
  girihWaveCascade: "Girih Wave Cascade Reveal",
  spiralGirihCurtain: "Spiral Girih Curtain Reveal",
  domainTunnelWeave: "Domain Tunnel Weave Reveal",
  echoingRosetteTunnel: "Echoing Rosette Tunnel Reveal",
  foldedSilkGrid: "Folded Silk Grid Reveal",
  doubleHelixLattice: "Double Helix Lattice Reveal",
  moebiusBloomLattice: "Moebius Bloom Lattice Reveal",
  breathingKleinGrid: "Breathing Klein Grid Reveal",
  auroraRibbonVeil: "Aurora Ribbon Veil Reveal",
  cellularRibbonBloom: "Cellular Ribbon Bloom Reveal",
  kleinRibbonBloom: "Klein Ribbon Bloom Reveal",
  harmonicKleinBloom: "Harmonic Klein Bloom Reveal",
};
