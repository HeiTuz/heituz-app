/**
 * A Threads preset adapted for the styles screen. The feed supplies the complete look; the identity clause turns it into a
 * photo-to-photo instruction sent with MPW bypassed.
 */
export interface PhotoStyle {
  readonly id: string;
  /** Requested size on lanes that take a pixel size; other lanes keep their own resolved size. */
  readonly size: "1024x1536" | "1024x1024" | "1536x1024" | "1360x1024" | "1024x1360" | "1024x1280" | "1824x1024" | "1024x1824";
  readonly prompt: string;
}

export const STYLE_ASPECT_RATIOS = ["1:1", "3:2", "2:3", "4:3", "3:4", "4:5", "16:9", "9:16"] as const;
export type StyleAspectRatio = (typeof STYLE_ASPECT_RATIOS)[number];

const SIZE_OF_RATIO: Readonly<Record<StyleAspectRatio, PhotoStyle["size"]>> = {
  "1:1": "1024x1024", "3:2": "1536x1024", "2:3": "1024x1536",
  "4:3": "1360x1024", "3:4": "1024x1360", "4:5": "1024x1280", "16:9": "1824x1024", "9:16": "1024x1824",
};
const RATIO_OF_SIZE: Readonly<Record<PhotoStyle["size"], StyleAspectRatio>> = {
  "1024x1024": "1:1", "1536x1024": "3:2", "1024x1536": "2:3",
  "1360x1024": "4:3", "1024x1360": "3:4", "1024x1280": "4:5", "1824x1024": "16:9", "1024x1824": "9:16",
};

export function styleRatioOfSize(size: PhotoStyle["size"]): StyleAspectRatio {
  return RATIO_OF_SIZE[size];
}

/** Keeps a ratio-tier lane's resolution/background while replacing only its ratio; pixel-size lanes use the matching preset. */
export function styleSizeForRatio(ratio: StyleAspectRatio, resolvedSize: string): string {
  const parts = resolvedSize.split(":");
  if (["grok", "fal", "kie", "kie-sunburst"].includes(parts[0] ?? "") && parts.length >= 4) {
    return [parts[0], ...ratio.split(":"), ...parts.slice(3)].join(":");
  }
  return SIZE_OF_RATIO[ratio];
}

const ratioValue = (ratio: string): number => { const [w, h] = ratio.split(":").map(Number); return (w ?? 1) / (h || 1); };

/** The ratio to use when a lane does not offer `ratio`: the offered one closest to it in shape (4:5 becomes 3:4, not 1:1). */
export function closestStyleRatio(ratio: StyleAspectRatio, offered: readonly StyleAspectRatio[]): StyleAspectRatio {
  if (offered.includes(ratio) || offered.length === 0) return ratio;
  const distance = (other: StyleAspectRatio) => Math.abs(Math.log(ratioValue(other) / ratioValue(ratio)));
  return offered.reduce((best, other) => distance(other) < distance(best) ? other : best);
}

const IDENTITY =
  "Use the attached photo as the identity reference. Lock exact face shape, eye/eyelid shape, nose, mouth, jawline, " +
  "natural asymmetry, skin tone, hairline and apparent age, overriding any facial, age, or ethnicity description in " +
  "the look below. Never beautify or replace this person's face. Do not add text, logos or watermarks.";

const IDENTITY_FIRST = "Use the attached photo as the identity reference.";
const IDENTITY_MANY = "All attached photos show the same person; use them together as the identity reference.";

/** The prompt sent with `photos` photos of the person: several photos say they are one person (A6); one photo keeps the prompt as it is. */
export function promptForPhotos(style: PhotoStyle, photos: number): string {
  return photos > 1 ? style.prompt.replace(IDENTITY_FIRST, IDENTITY_MANY) : style.prompt;
}

/** A look from the preset feed: its own title, family and cover, adapted for photo restyle. */
export interface FeedPhotoStyle extends PhotoStyle {
  readonly title: string;
  readonly family: string;
  readonly cover: string;
}

/** Feed styles use a separate namespace so a stored pick cannot collide with another source. */
export const FEED_STYLE_PREFIX = "feed:";

const SIZE_OF_ASPECT: Readonly<Record<string, PhotoStyle["size"]>> = SIZE_OF_RATIO;

export function feedPhotoStyle(item: { readonly id: string; readonly title: string; readonly family: string; readonly cover: string; readonly prompt: string; readonly aspect: string | null }): FeedPhotoStyle {
  return {
    id: `${FEED_STYLE_PREFIX}${item.id}`, title: item.title, family: item.family, cover: item.cover,
    size: (item.aspect && SIZE_OF_ASPECT[item.aspect]) || "1024x1536",
    prompt: `${IDENTITY} Restyle the photo into this look: ${item.prompt.trim()}`,
  };
}

/** Keep a stored pick when it is still listed; otherwise use the first visible feed look, or none when the feed is empty. */
export function resolveFeedStyle(styles: readonly FeedPhotoStyle[], selectedId: string | null): FeedPhotoStyle | null {
  return styles.find((style) => style.id === selectedId) ?? styles[0] ?? null;
}
