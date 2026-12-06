export const NODE_PREVIEW_HEIGHT = 240;
const NODE_PREVIEW_MIN_WIDTH = 180;
const NODE_PREVIEW_MAX_WIDTH = 420;

const positive = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;

/** The preview is as wide as the picture's shape asks, within the node's limits. */
function widthForRatio(width: number, height: number): number {
  return Math.round(Math.min(NODE_PREVIEW_MAX_WIDTH, Math.max(NODE_PREVIEW_MIN_WIDTH, NODE_PREVIEW_HEIGHT * (width / height))));
}

export type PreviewSource = {
  size?: string | null;
  imageUrl?: string | null;
  resultExecution?: { result?: { url?: string; width?: number | null; height?: number | null } } | undefined;
  imagePixels?: { url?: string; width?: number | null; height?: number | null } | undefined;
};

/**
 * The shape of the picture the node shows: the pixels its file really has when the result recorded them (and still
 * belongs to the shown image), otherwise the requested size.
 */
export function getPreviewWidth(source: PreviewSource): number {
  const result = source.resultExecution?.result ?? source.imagePixels;
  if (result && result.url === source.imageUrl && positive(result.width) && positive(result.height)) {
    return widthForRatio(result.width, result.height);
  }
  const match = /^(\d+)x(\d+)$/.exec(source.size ?? "");
  if (!match) return NODE_PREVIEW_HEIGHT;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return positive(width) && positive(height) ? widthForRatio(width, height) : NODE_PREVIEW_HEIGHT;
}
