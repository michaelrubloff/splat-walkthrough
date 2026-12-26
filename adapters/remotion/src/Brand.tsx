// Branding layer (transparent): the opening title, the lower-third label and the end card, from src/brand.json.
// Rendered on its own (ProRes 4444 with alpha) and composited over the walk by tools/mixvo.py --brand ([brand-layer]).
//
// The starter's look is a neutral placeholder: headlines Archivo 500 with the key phrase in 800, labels Source Sans 3
// in letterspaced capitals, a dark ground, a muted accent, and a text wordmark where the logo goes. Before the first
// review, rebuild it on the real identity of the place or organization ([brand-research], story.md 9): their logo
// (public/brand/, named in brand.json card.logo / card.byLogo; vectors stay crisp at 4K), color tokens (brand.json
// colors), fonts (load their WOFF2 files below as these two are, or take them from @remotion/google-fonts, which needs
// the network at every render) and graphic motifs. Cite the sources in the README. A placeholder is never presented as
// a design.
import { AbsoluteFill, cancelRender, continueRender, delayRender, Img, interpolate, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { ARCHIVO, LATIN, SOURCE_SANS } from "./fontFiles";
import { DURATION_IN_FRAMES, FPS } from "./motion";
import BRAND_JSON from "./brand.json";

// The two families come from the project's own files (src/fonts/), so no render needs the network for them.
const loadFont = ({ family, url }: { family: string; url: string }, weights: string[]) => {
  for (const weight of weights) {
    const handle = delayRender(`Loading ${family} ${weight}`, { timeoutInMilliseconds: 60000 });
    const face = new FontFace(family, `url(${url})`, { weight, style: "normal", unicodeRange: LATIN });
    face.load().then(() => {
      document.fonts.add(face);
      continueRender(handle);
    }).catch(cancelRender);
  }
  // quoted for the styles: CSS drops a bare name with a part that starts with a digit (Source Sans 3)
  return `"${family.replace(/["\\]/g, "\\$&")}"`;
};
const HEAD = loadFont(ARCHIVO, ["500", "800"]);
const LABEL = loadFont(SOURCE_SANS, ["400", "500"]);

export type BrandSpec = {
  PLACEHOLDER?: string; // the starter's warning that nothing here is a design yet: delete it with the placeholders
  eyebrow: string; // mono label above the opening title
  title: [string, string]; // the film's promise: [lead words, key phrase (set bold)]
  titleIn: number; // s
  titleOut: number; // s
  lower: string; // the lower-third label, verbatim
  lowerIn: number; // s: when the framing line starts (from the voice timing)
  lowerOut: number; // s
  endCardS: number; // s after the walk's last frame
  // color tokens as #RRGGBB: ground (end card, scrims), accent, light (labels), body (card text), white (headlines)
  colors?: Partial<Record<"ground" | "accent" | "light" | "body" | "white", string>>;
  card: {
    lead?: string; // mono line above the logo (the place)
    pre?: string; // words before the logo ("captured with", "a film by")
    logo?: string; // the main logo, a file in public/ (e.g. "brand/logo.svg")
    wordmark?: string; // set as type when there is no logo file
    tagline?: [string, string]; // below the logo: [plain, bold]
    byLogo?: string; // a second, smaller logo at the foot of the card (e.g. the producer's), in public/
  };
};
export const BRAND = BRAND_JSON as BrandSpec;
export const BRAND_FRAMES = DURATION_IN_FRAMES + Math.round(BRAND.endCardS * FPS);

const C = {
  ground: "#111418",
  accent: "#8FA3B8",
  light: "#E8ECF0",
  body: "#D2D8DE",
  white: "#FFFFFF",
  ...BRAND.colors,
};
const rgba = (hex: string, a: number) => {
  const n = parseInt(hex.replace("#", ""), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};
// Subtitles (tts/subs.ass) sit at the bottom: 42 px lines at 1080p in 16:9 (MarginV 62), 50 px in 9:16 (MarginV 340),
// 44 px in 4:5 (MarginV 110), 42 px in 1:1 (MarginV 72). The lower-third label's bottom edge stays at least this far
// above the frame's bottom (at 1080 short side; scaled by min(width, height) / 1080), so they never meet.
export const SUB_BAND_PX = 280;
export const subBandFor = (width: number, height: number): number => {
  if (width > height) return SUB_BAND_PX; // 16:9: unchanged
  if (height / width >= 1.5) return 540; // 9:16: clears MarginV 340 + 2 lines of 50 px subtitles
  if (height / width >= 1.15) return 290; // 4:5: clears MarginV 110 + 2 lines of 44 px subtitles
  return 240; // 1:1: clears MarginV 72 + 2 lines of 42 px subtitles
};

const ramp = (t: number, a: number, b: number) =>
  interpolate(t, [a, b], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
const out = (t: number, a: number, b: number) => 1 - ramp(t, a, b);
const easeOut = (x: number) => 1 - Math.pow(1 - x, 3);

export const Brand: React.FC = () => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const upright = height >= width;
  const tall = height / width >= 1.5; // 9:16 vertical
  const k = Math.min(width, height) / 1080; // short-side scale: 1.0 at 1080p for every shape
  const padX = (upright ? 72 : 120) * k;
  const subBand = subBandFor(width, height);
  const t = frame / FPS;
  const walkEnd = DURATION_IN_FRAMES / FPS;
  const mono = (size: number, color = C.light): React.CSSProperties => ({
    fontFamily: LABEL,
    fontWeight: 400,
    fontSize: size * k,
    letterSpacing: `${0.22}em`,
    textTransform: "uppercase",
    color,
  });

  // opening title: horizontal scrim in 16:9; vertical band scrim in upright/square frames so narrow frames stay clean
  const tIn = BRAND.titleIn;
  const titleOut = out(t, BRAND.titleOut - 0.6, BRAND.titleOut);
  const scrimA = ramp(t, tIn - 0.2, tIn + 0.4) * titleOut;
  const eyeA = easeOut(ramp(t, tIn, tIn + 0.5)) * titleOut;
  const l1 = easeOut(ramp(t, tIn + 0.15, tIn + 0.75));
  const l2 = easeOut(ramp(t, tIn + 0.35, tIn + 0.95));
  // lower third
  const lowA = easeOut(ramp(t, BRAND.lowerIn, BRAND.lowerIn + 0.5)) * out(t, BRAND.lowerOut - 0.5, BRAND.lowerOut);
  // end card: the ground fades in over 0.6 s from the walk's last frame; the logo, then the words
  const groundA = ramp(t, walkEnd, walkEnd + 0.6);
  const logoA = easeOut(ramp(t, walkEnd + 0.3, walkEnd + 1.1));
  const wordsA = easeOut(ramp(t, walkEnd + 0.7, walkEnd + 1.5));
  const footA = easeOut(ramp(t, walkEnd + 1.1, walkEnd + 1.9));

  const scrimBg = upright
    ? `linear-gradient(180deg, ${rgba(C.ground, 0)} ${tall ? "16%" : "18%"}, ${rgba(C.ground, 0.74)} ${tall ? "42%" : "44%"}, ${rgba(C.ground, 0.74)} ${tall ? "62%" : "68%"}, ${rgba(C.ground, 0)} ${tall ? "86%" : "92%"})`
    : `linear-gradient(90deg, ${rgba(C.ground, 0.78)} 0%, ${rgba(C.ground, 0.5)} 38%, ${rgba(C.ground, 0)} 70%)`;

  return (
    <AbsoluteFill style={{ backgroundColor: "transparent" }}>
      {scrimA > 0 && (
        <AbsoluteFill
          style={{
            opacity: scrimA,
            background: scrimBg,
          }}
        />
      )}
      {eyeA > 0 && (
        <div
          style={
            upright
              ? { position: "absolute", left: padX, right: padX, top: height * (tall ? 0.41 : 0.39) }
              : { position: "absolute", left: 120 * k, top: height * 0.5 - 150 * k }
          }
        >
          <div style={{ ...mono(upright ? 16 : 17), opacity: eyeA, display: "flex", alignItems: "center", gap: (upright ? 14 : 18) * k }}>
            <div style={{ width: (upright ? 36 : 44) * k, height: Math.max(1, 1.5 * k), backgroundColor: C.light, opacity: 0.8, flexShrink: 0 }} />
            {BRAND.eyebrow}
          </div>
          <div
            style={{
              fontFamily: HEAD,
              color: C.white,
              fontSize: (upright ? 64 : 76) * k,
              lineHeight: upright ? 1.1 : 1.08,
              letterSpacing: "-0.02em",
              marginTop: (upright ? 22 : 26) * k,
              textShadow: `0 ${2 * k}px ${18 * k}px ${rgba(C.ground, 0.45)}`,
            }}
          >
            <div style={{ fontWeight: 500, opacity: l1 * titleOut, transform: `translateY(${(1 - l1) * 14 * k}px)` }}>
              {BRAND.title[0]}
            </div>
            <div style={{ fontWeight: 800, opacity: l2 * titleOut, transform: `translateY(${(1 - l2) * 14 * k}px)` }}>
              {BRAND.title[1]}
            </div>
          </div>
        </div>
      )}
      {lowA > 0 && (
        <div
          style={{
            position: "absolute",
            left: upright ? padX : 96 * k,
            ...(upright ? { maxWidth: width - 2 * padX } : {}),
            bottom: subBand * k,
            opacity: lowA,
            transform: `translateX(${(1 - lowA) * -18 * k}px)`,
            display: "flex",
            alignItems: "center",
            gap: 14 * k,
            padding: `${12 * k}px ${20 * k}px`,
            backgroundColor: rgba(C.ground, 0.62),
            border: `${Math.max(1, k)}px solid ${rgba(C.light, 0.22)}`,
          }}
        >
          <div style={{ width: 4 * k, height: 22 * k, backgroundColor: C.accent, flexShrink: 0 }} />
          <span style={{ ...mono(upright ? 16 : 18), whiteSpace: upright ? "normal" : "nowrap", lineHeight: upright ? 1.3 : undefined }}>
            {BRAND.lower}
          </span>
        </div>
      )}
      {groundA > 0 && (
        <AbsoluteFill style={{ opacity: groundA, backgroundColor: C.ground }}>
          <AbsoluteFill
            style={{ background: `radial-gradient(ellipse at 50% 46%, ${rgba(C.accent, 0.14)} 0%, ${rgba(C.ground, 0)} 55%)` }}
          />
          <AbsoluteFill
            style={{
              justifyContent: "center",
              alignItems: "center",
              flexDirection: "column",
              ...(upright ? { padding: `0 ${padX}px`, boxSizing: "border-box" } : {}),
            }}
          >
            {BRAND.card.lead && (
              <div style={{ ...mono(upright ? 18 : 20), opacity: logoA, marginBottom: 22 * k, textAlign: "center" }}>
                {BRAND.card.lead}
              </div>
            )}
            {BRAND.card.pre && (
              <div
                style={{
                  fontFamily: HEAD,
                  fontWeight: 500,
                  fontSize: (upright ? 30 : 34) * k,
                  color: C.body,
                  opacity: logoA,
                  marginBottom: 18 * k,
                  textAlign: "center",
                }}
              >
                {BRAND.card.pre}
              </div>
            )}
            {BRAND.card.logo ? (
              <Img
                src={staticFile(BRAND.card.logo)}
                style={{
                  width: upright ? Math.min(720 * k, width * 0.58) : 720 * k,
                  opacity: logoA,
                  transform: `translateY(${(1 - logoA) * 10 * k}px)`,
                }}
              />
            ) : (
              <div
                style={{
                  fontFamily: HEAD,
                  fontWeight: 800,
                  fontSize: (upright ? 74 : 96) * k,
                  letterSpacing: "-0.02em",
                  color: C.white,
                  opacity: logoA,
                  textAlign: "center",
                  transform: `translateY(${(1 - logoA) * 10 * k}px)`,
                }}
              >
                {BRAND.card.wordmark ?? ""}
              </div>
            )}
            {BRAND.card.tagline && (
              <div
                style={{
                  fontFamily: HEAD,
                  fontSize: (upright ? 36 : 40) * k,
                  lineHeight: upright ? 1.24 : undefined,
                  letterSpacing: "-0.015em",
                  color: C.white,
                  marginTop: (upright ? 38 : 46) * k,
                  opacity: wordsA,
                  textAlign: "center",
                }}
              >
                {/* no space after a closing dash ("the property—and"); a space otherwise */}
                <span style={{ fontWeight: 500 }}>
                  {BRAND.card.tagline[0]}
                  {/[—–]$/.test(BRAND.card.tagline[0]) ? "" : " "}
                </span>
                <span style={{ fontWeight: 800 }}>{BRAND.card.tagline[1]}</span>
              </div>
            )}
          </AbsoluteFill>
          {BRAND.card.byLogo && (
            <div
              style={{
                position: "absolute",
                bottom: (tall ? 180 : height > width ? 96 : 72) * k,
                width: "100%",
                display: "flex",
                justifyContent: "center",
                alignItems: "center",
                gap: 18 * k,
                opacity: footA,
              }}
            >
              <span style={mono(15)}>by</span>
              <Img src={staticFile(BRAND.card.byLogo)} style={{ height: 38 * k }} />
            </div>
          )}
        </AbsoluteFill>
      )}
    </AbsoluteFill>
  );
};
