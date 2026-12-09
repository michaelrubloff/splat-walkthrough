/** The standard deviation added to a splat in view space, in meters. */
export const dofRadius = (depth: number, focus: number, apertureAngle: number, focusBand: number): number => {
  if (depth <= 0 || apertureAngle <= 0) return 0;
  return depth * Math.tan(apertureAngle / 2) * Math.max(0, Math.abs(depth - focus) / depth - focusBand);
};
