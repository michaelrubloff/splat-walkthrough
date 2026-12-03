import { Composition } from "remotion";
import { Walkthrough, WalkthroughProps } from "./Walkthrough";
import { DURATION_IN_FRAMES, FPS } from "./motion";
import { SURVEY, Survey, type SurveyProps } from "./Survey";
import { BRAND_FRAMES, Brand } from "./Brand";

export const MyComposition = () => {
  return (
    <>
      <Composition
        id="Walkthrough"
        component={Walkthrough}
        durationInFrames={DURATION_IN_FRAMES}
        fps={FPS}
        width={1920}
        height={1080}
        defaultProps={{ mode: "final", withAudio: true } satisfies WalkthroughProps}
      />
      {/* High-resolution masters for YouTube (same camera, same look) */}
      <Composition
        id="Walkthrough4K"
        component={Walkthrough}
        durationInFrames={DURATION_IN_FRAMES}
        fps={FPS}
        width={3840}
        height={2160}
        defaultProps={{ mode: "final", withAudio: true } satisfies WalkthroughProps}
      />
      <Composition
        id="Walkthrough6K"
        component={Walkthrough}
        durationInFrames={DURATION_IN_FRAMES}
        fps={FPS}
        width={6144}
        height={3456}
        defaultProps={{ mode: "final", withAudio: true } satisfies WalkthroughProps}
      />
      <Composition
        id="Walkthrough8K"
        component={Walkthrough}
        durationInFrames={DURATION_IN_FRAMES}
        fps={FPS}
        width={7680}
        height={4320}
        defaultProps={{ mode: "final", withAudio: true } satisfies WalkthroughProps}
      />
      {/* Low-res metering pass for auto-exposure / AWB (tools/exposure.py). Without the film's effects: the phone
          would otherwise lift a night back up and take the blue out of snow */}
      <Composition
        id="Meter"
        component={Walkthrough}
        durationInFrames={DURATION_IN_FRAMES}
        fps={FPS}
        width={320}
        height={180}
        defaultProps={{ mode: "meter", withAudio: false, debug: { noFx: true } } satisfies WalkthroughProps}
      />
      {/* Fast choreography preview (no AE / noise) */}
      <Composition
        id="Preview"
        component={Walkthrough}
        durationInFrames={DURATION_IN_FRAMES}
        fps={FPS}
        width={640}
        height={360}
        defaultProps={{ mode: "meter", withAudio: false } satisfies WalkthroughProps}
      />
      {/* Branding layer (title, lower third, end card) with alpha: composited by tools/mixvo.py --brand */}
      <Composition id="Brand" component={Brand} durationInFrames={BRAND_FRAMES} fps={FPS} width={1920} height={1080} />
      <Composition id="Brand4K" component={Brand} durationInFrames={BRAND_FRAMES} fps={FPS} width={3840} height={2160} />
      {/* Location scouting stills (tools/mkviews.py → src/generated/survey.json) */}
      <Composition
        id="Survey"
        component={Survey}
        durationInFrames={Math.max(1, SURVEY.length)}
        fps={FPS}
        width={960}
        height={540}
        defaultProps={{} satisfies SurveyProps}
      />
    </>
  );
};
