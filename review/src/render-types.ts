import type { FilmDoc, Stale } from "./film-types.ts";

export type EngineKind = FilmDoc["project"]["engine"];
export type RenderChoiceId = "preview" | "final" | "4k";

export type GpuFacts = {
  index: number | null;
  gpuCount: number | null;
  name: string | null;
  memoryTotalMiB: number | null;
  memoryUsedMiB: number | null;
  memoryFreeMiB: number | null;
  unified: boolean;
  source: "nvidia-smi" | "macos" | "windows" | "unknown";
};

export type MachineFacts = {
  platform: string;
  gpu: GpuFacts;
  systemMemoryTotalMiB: number | null;
  systemMemoryFreeMiB: number | null;
  cpuCores: number | null;
  diskFreeMiB: number | null;
};

export type RenderCommandSpec = {
  command: string;
  args: string[];
};

export type TimeEstimateSource = "same-choice" | "scaled" | "rule-of-thumb";

export type TimeEstimate = {
  minSeconds: number;
  maxSeconds: number;
  expectedSeconds: number;
  secondsPerFrame: number;
  source: TimeEstimateSource;
  note: string;
};

export type MemoryEstimate = {
  gpuMiB: number | null;
  gpuSource: "measured" | "estimated" | "unknown";
  systemMiB: number | null;
  diskMiB: number;
  diskSource: "history" | "rule-of-thumb";
};

export type VerdictKind = "ready" | "tight" | "not_enough" | "could_not_check";

export type RenderVerdict = {
  kind: VerdictKind;
  message: string;
};

export type RenderChoicePlan = {
  id: RenderChoiceId;
  label: string;
  description: string;
  width: number;
  height: number;
  frames: number;
  outputFile: string;
  command: RenderCommandSpec | null;
  time: TimeEstimate;
  memory: MemoryEstimate;
  verdict: RenderVerdict;
};

export type RenderPlan = {
  look?: string;
  engine: EngineKind;
  disabledReason: string | null;
  stale: Stale;
  machine: MachineFacts;
  splatCount: number | null;
  choices: RenderChoicePlan[];
};

export type RenderState =
  | { status: "idle"; warning?: string }
  | {
      status: "running";
      warning?: string;
      choice: RenderChoiceId;
      label: string;
      engine: EngineKind;
      outputFile: string;
      width: number;
      height: number;
      frame: number;
      totalFrames: number;
      startedAt: string;
      elapsedSeconds: number;
      etaSeconds: number | null;
      canceling: boolean;
    }
  | {
      status: "done";
      choice: RenderChoiceId;
      label: string;
      engine: EngineKind;
      outputFile: string;
      outputPath: string;
      width: number;
      height: number;
      frames: number;
      elapsedSeconds: number;
      peakGpuMemoryMiB: number | null;
      finishedAt: string;
    }
  | {
      status: "failed";
      choice: RenderChoiceId;
      label: string;
      engine: EngineKind;
      outputFile: string;
      message: string;
      exitCode: number | null;
      lastLines: string[];
      elapsedSeconds: number;
      finishedAt: string;
    };

export type RenderHistoryRecord = {
  finishedAt: string;
  choice: RenderChoiceId;
  engine: EngineKind;
  width: number;
  height: number;
  frames: number;
  seconds: number;
  splatCount: number | null;
  gpuName: string | null;
  peakGpuMemoryMiB: number | null;
  outputBytes?: number | null;
  outputFile?: string;
  look?: string; // the look it was rendered with; absent for the film as it is
};

export type RenderPanelState = {
  open: boolean;
  loading: boolean;
  scanReleased: boolean;
  plan: RenderPlan | null;
  render: RenderState;
  armedForceChoice: RenderChoiceId | null;
  error: string | null;
};
