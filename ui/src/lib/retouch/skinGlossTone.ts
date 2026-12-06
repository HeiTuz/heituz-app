const F = Math.fround;

function toneByte(input: number): number {
  const normalized = F(input * F(1 / 255));
  const twice = F(input + input);
  const highBase = F(F(input / 128) * F(255 - input));
  const high = F(F(Math.sqrt(normalized)) * F(twice - 255) + highBase);
  const lowBase = F(F(input * input) / 128);
  const low = F(F(normalized * normalized) * F(255 - twice) + lowBase);
  return Math.max(0, Math.min(255, Math.trunc(input < 129 ? low : high)));
}

const DETECTION_CURVE = Uint8Array.from({ length: 256 }, (_, index) => toneByte(index));

export function prepareSkinGlossDetectionTones(grayscale: Uint8Array): Uint8Array {
  return grayscale.map(value => DETECTION_CURVE[value] ?? 0);
}
