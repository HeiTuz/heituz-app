// V1 cases (plan 8.2 V1, 정본 6.9 색감·피부 row): the four color sliders (brightness, contrast, saturation, temperature)
// at both ends and the middle, the auto color candidates (levels, grayworld, and the combo re-measure), the look LUT,
// and one combination of all three. Photos are repo-tracked originals referenced by their detect-manifest id, so the
// packed detection, the photo sha256 and the render all read the same bytes (packDetect.mjs 3.1).
// A case is { id, lane: "v1", photo, color?, levels?, filter?, auto? }: color patches recipe.color, levels patches
// recipe.levels.rgb, filter is { id, strength } of the synthetic look LUT (RGTEST1, built by packRender.mjs from a
// deterministic non-identity RGB-axis mix — the real look assets wait for the Q/E1 approval, so no out-of-repo file is
// needed), auto is the auto color candidate applied before the case's own color/levels.
export const V1_PHOTOS = ["juri-frontal", "xiaolan-frontal"];

/** Photos outside the detect manifest: the measurement record's 24-patch chart (the sRGB-tagged control of
 * color/samples/chart_p3.png — the P3-tagged sibling would bake engine-specific ICC conversion into a golden).
 * Sources stay out of the repo and the manifest records their path and sha256. */
export const V1_PHOTOS_EXTRA = [
  { id: "chart24", source: "~/exports/imggen2-mobile-spec-probe-20261125/color/samples/chart_srgb.png" },
];

const SLIDERS = ["brightness", "contrast", "saturation", "temperature"];
const sliderCases = (photo) => SLIDERS.flatMap((key) => [
  { id: `r1-${photo}-${key}-p100`, lane: "v1", photo, color: { [key]: 100 } },
  { id: `r1-${photo}-${key}-n100`, lane: "v1", photo, color: { [key]: -100 } },
  { id: `r1-${photo}-${key}-p050`, lane: "v1", photo, color: { [key]: 50 } },
]);

export const V1_CASES = [
  ...V1_PHOTOS.flatMap(sliderCases),
  ...V1_PHOTOS.flatMap((photo) => [
    { id: `r1-${photo}-auto-levels`, lane: "v1", photo, auto: "levels" },
    { id: `r1-${photo}-auto-grayworld`, lane: "v1", photo, auto: "grayworld" },
    { id: `r1-${photo}-auto-combo`, lane: "v1", photo, auto: "combo" },
    { id: `r1-${photo}-look-test`, lane: "v1", photo, filter: { id: "RGTEST1", strength: 100 } },
    { id: `r1-${photo}-look-test-050`, lane: "v1", photo, filter: { id: "RGTEST1", strength: 50 } },
    { id: `r1-${photo}-combo`, lane: "v1", photo, auto: "grayworld", color: { brightness: 20 }, filter: { id: "RGTEST1", strength: 50 } },
  ]),
  // 정본 6.9 색감·피부 inputs beyond the repo photos: the 24-patch chart and two generated results (A3 half-body,
  // B3 neon style), reused from the measurement record — no generation calls. Auto color on a calibration chart and
  // on both generation styles, plus the look LUT on each new source. Cases for the repo photos above stay untouched.
  ...["chart24", "A3", "B3"].flatMap((photo) => [
    { id: `r1-${photo}-auto-levels`, lane: "v1", photo, auto: "levels" },
    { id: `r1-${photo}-auto-grayworld`, lane: "v1", photo, auto: "grayworld" },
    { id: `r1-${photo}-auto-combo`, lane: "v1", photo, auto: "combo" },
    { id: `r1-${photo}-look-test`, lane: "v1", photo, filter: { id: "RGTEST1", strength: 100 } },
  ]),
];
