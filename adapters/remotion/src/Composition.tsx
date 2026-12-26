import { Composition } from "remotion";
import { Walkthrough, WalkthroughProps } from "./Walkthrough";
import { DURATION_IN_FRAMES, FPS, SHAPE } from "./motion";
import { shapeSize } from "./shape";
import { SURVEY, Survey, type SurveyProps } from "./Survey";
import { BRAND_FRAMES, Brand } from "./Brand";

const [W1080, H1080] = shapeSize(SHAPE, "1080p");
const [W4K, H4K] = shapeSize(SHAPE, "4K");
const [W6K, H6K] = shapeSize(SHAPE, "6K");
const [W8K, H8K] = shapeSize(SHAPE, "8K");
const [WMETER, HMETER] = shapeSize(SHAPE, "meter");
const [WPREV, HPREV] = shapeSize(SHAPE, "preview");

export const MyComposition = () => {
  return (
    <>
      <Composition
        id="Walkthrough"
        component={Walkthrough}
        durationInFrames={DURATION_IN_FRAMES}
        fps={FPS}
        width={W1080}
        height={H1080}
        defaultProps={{ mode: "final", withAudio: true } satisfies WalkthroughProps}
      />
      {/* High-resolution masters for YouTube (same camera, same look) */}
      <Composition
        id="Walkthrough4K"
        component={Walkthrough}
        durationInFrames={DURATION_IN_FRAMES}
        fps={FPS}
        width={W4K}
        height={H4K}
        defaultProps={{ mode: "final", withAudio: true } satisfies WalkthroughProps}
      />
      <Composition
        id="Walkthrough6K"
        component={Walkthrough}
        durationInFrames={DURATION_IN_FRAMES}
        fps={FPS}
        width={W6K}
        height={H6K}
        defaultProps={{ mode: "final", withAudio: true } satisfies WalkthroughProps}
      />
      <Composition
        id="Walkthrough8K"
        component={Walkthrough}
        durationInFrames={DURATION_IN_FRAMES}
        fps={FPS}
        width={W8K}
        height={H8K}
        defaultProps={{ mode: "final", withAudio: true } satisfies WalkthroughProps}
      />
      {/* Low-res metering pass for auto-exposure / AWB (tools/exposure.py). Without the film's effects: the phone
          would otherwise lift a night back up and take the blue out of snow */}
      <Composition
        id="Meter"
        component={Walkthrough}
        durationInFrames={DURATION_IN_FRAMES}
        fps={FPS}
        width={WMETER}
        height={HMETER}
        defaultProps={{ mode: "meter", withAudio: false, debug: { noFx: true } } satisfies WalkthroughProps}
      />
      {/* Fast choreography preview (no AE / noise) */}
      <Composition
        id="Preview"
        component={Walkthrough}
        durationInFrames={DURATION_IN_FRAMES}
        fps={FPS}
        width={WPREV}
        height={HPREV}
        defaultProps={{ mode: "meter", withAudio: false } satisfies WalkthroughProps}
      />
      {/* Branding layer (title, lower third, end card) with alpha: composited by tools/mixvo.py --brand */}
      <Composition id="Brand" component={Brand} durationInFrames={BRAND_FRAMES} fps={FPS} width={W1080} height={H1080} />
      <Composition id="Brand4K" component={Brand} durationInFrames={BRAND_FRAMES} fps={FPS} width={W4K} height={H4K} />
      <Composition id="Brand6K" component={Brand} durationInFrames={BRAND_FRAMES} fps={FPS} width={W6K} height={H6K} />
      <Composition id="Brand8K" component={Brand} durationInFrames={BRAND_FRAMES} fps={FPS} width={W8K} height={H8K} />
      {/* Location scouting stills (tools/mkviews.py -> src/generated/survey.json; wide 960x540 for Stage 1) */}
      <Composition
        id="Survey"
        component={Survey}
        durationInFrames={Math.max(1, SURVEY.length)}
        fps={FPS}
        width={960}
        height={540}
        defaultProps={{} satisfies SurveyProps}
        calculateMetadata={({ props }: { props: SurveyProps }) =>
          props.views?.length ? { durationInFrames: props.views.length, width: 1440, height: 810 } : {}
        }
      />
    </>
  );
};
