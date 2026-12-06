export interface LegGlobalStretchInput {
  degree: number;
  ratio: number;
  thigh: number;
  shin: number;
  segment: number;
  reference: number;
}

export function legGlobalStretch({ degree, ratio, thigh, shin, segment, reference }: LegGlobalStretchInput): number {
  if (!(reference > 0)) return 0;
  if (segment / reference < 0.3) return 0;
  return (Math.max(degree, 1) - 1) * ratio * (0.35 * thigh + 1.0 * shin);
}
