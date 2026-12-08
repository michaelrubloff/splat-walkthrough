export type EnginePath = "radix" | "spark";

export const enginePathFor = (mod: unknown): EnginePath =>
  typeof mod === "object" &&
  mod !== null &&
  "ENGINE_KIND" in mod &&
  (mod as { ENGINE_KIND?: unknown }).ENGINE_KIND === "radix"
    ? "radix"
    : "spark";
