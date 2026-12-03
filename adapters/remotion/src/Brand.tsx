// Branding layer (transparent): the opening title, the lower-third label and the end card, from src/brand.json.
// Rendered on its own (ProRes 4444 with alpha) and composited over the walk by tools/mixvo.py --brand ([brand-layer]).
//
// The starter's look is a neutral placeholder: headlines Archivo 500 with the key phrase in 800, labels Source Sans 3
// in letterspaced capitals, a dark ground, a muted accent, and a text wordmark where the logo goes. Before the first
// review, rebuild it on the real identity of the place or organisation ([brand-research], story.md 9): their logo
// (public/brand/, named in brand.json card.logo / card.byLogo; vectors stay crisp at 4K), colour tokens (brand.json
// colors), fonts (swap the loadFont calls below for theirs from @remotion/google-fonts) and graphic motifs. Cite the
// sources in the README. A placeholder is never presented as a design.
import { AbsoluteFill, Img, interpolate, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { loadFont as loadArchivo } from "@remotion/google-fonts/Archivo";
import { loadFont as loadSourceSans } from "@remotion/google-fonts/SourceSans3";
import { DURATION_IN_FRAMES, FPS } from "./motion";
import BRAND_JSON from "./brand.json";

const { fontFamily: HEAD } = loadArchivo("normal", { weights: ["500", "800"], subsets: ["latin"] });
const { fontFamily: LABEL } = loadSourceSans("normal", { weights: ["400", "500"], subsets: ["latin"] });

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
  // colour tokens as #RRGGBB: ground (end card, scrims), accent, light (labels), body (card text), white (headlines)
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
// Subtitles (tts/subs.ass) sit at the bottom: 42 px lines at 1080p, two at most, 62 px above the edge. The label's
// bottom edge stays at least this far above the frame's bottom (at 1080p; scaled), so they never meet.
export const SUB_BAND_PX = 280;

const ramp = (t: number, a: number, b: number) =>
  interpolate(t, [a, b], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
const out = (t: number, a: number, b: number) => 1 - ramp(t, a, b);
const easeOut = (x: number) => 1 - Math.pow(1 - x, 3);

export const Brand: React.FC = () => {
  const frame = useCurrentFrame();
  const { height } = useVideoConfig();
  const k = height / 1080; // designed at 1080p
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

  // opening title: a scrim from the left, the mono eyebrow, then the two headline lines rising in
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

  return (
    <AbsoluteFill style={{ backgroundColor: "transparent" }}>
      {scrimA > 0 && (
        <AbsoluteFill
          style={{
            opacity: scrimA,
            background: `linear-gradient(90deg, ${rgba(C.ground, 0.78)} 0%, ${rgba(C.ground, 0.5)} 38%, ${rgba(C.ground, 0)} 70%)`,
          }}
        />
      )}
      {eyeA > 0 && (
        <div style={{ position: "absolute", left: 120 * k, top: height * 0.5 - 150 * k }}>
          <div style={{ ...mono(17), opacity: eyeA, display: "flex", alignItems: "center", gap: 18 * k }}>
            <div style={{ width: 44 * k, height: Math.max(1, 1.5 * k), backgroundColor: C.light, opacity: 0.8 }} />
            {BRAND.eyebrow}
          </div>
          <div
            style={{
              fontFamily: HEAD,
              color: C.white,
              fontSize: 76 * k,
              lineHeight: 1.08,
              letterSpacing: "-0.02em",
              marginTop: 26 * k,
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
            left: 96 * k,
            bottom: SUB_BAND_PX * k,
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
          <div style={{ width: 4 * k, height: 22 * k, backgroundColor: C.accent }} />
          <span style={{ ...mono(18), whiteSpace: "nowrap" }}>{BRAND.lower}</span>
        </div>
      )}
      {groundA > 0 && (
        <AbsoluteFill style={{ opacity: groundA, backgroundColor: C.ground }}>
          <AbsoluteFill
            style={{ background: `radial-gradient(ellipse at 50% 46%, ${rgba(C.accent, 0.14)} 0%, ${rgba(C.ground, 0)} 55%)` }}
          />
          <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", flexDirection: "column" }}>
            {BRAND.card.lead && (
              <div style={{ ...mono(20), opacity: logoA, marginBottom: 22 * k }}>{BRAND.card.lead}</div>
            )}
            {BRAND.card.pre && (
              <div
                style={{
                  fontFamily: HEAD,
                  fontWeight: 500,
                  fontSize: 34 * k,
                  color: C.body,
                  opacity: logoA,
                  marginBottom: 18 * k,
                }}
              >
                {BRAND.card.pre}
              </div>
            )}
            {BRAND.card.logo ? (
              <Img
                src={staticFile(BRAND.card.logo)}
                style={{ width: 720 * k, opacity: logoA, transform: `translateY(${(1 - logoA) * 10 * k}px)` }}
              />
            ) : (
              <div
                style={{
                  fontFamily: HEAD,
                  fontWeight: 800,
                  fontSize: 96 * k,
                  letterSpacing: "-0.02em",
                  color: C.white,
                  opacity: logoA,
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
                  fontSize: 40 * k,
                  letterSpacing: "-0.015em",
                  color: C.white,
                  marginTop: 46 * k,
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
                bottom: 72 * k,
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
