/**
 * U3c, per image: a prompt writer with a spread varies every image its batch
 * makes. The batch is the image nodes the writer feeds directly, in graph order, each counted with its `n`; image k of a node
 * is told its place among all of them. The engine plans with this and the canvas previews with it, so both count alike.
 */

/** One image node a writer feeds, with the number of images it asks for. */
export interface VariationFeed {
  readonly id: string;
  readonly count: number;
}

/** A node's `n` as the batch counts it: a whole number of at least one, anything else one (the plan refuses a bad `n` on its own). */
export function feedCount(raw: unknown): number {
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 1 ? raw : 1;
}

/**
 * Where image `copy` (1-based) of node `id` stands among every image of the batch, or nothing when the batch is one image or
 * the node is not in it. A batch of single-image nodes gives each node the place it had when nodes, not images, were counted.
 */
export function variationPlace(feeds: readonly VariationFeed[], id: string, copy: number): { index: number; count: number } | undefined {
  let offset = -1;
  let total = 0;
  for (const feed of feeds) {
    const size = Math.max(1, feed.count);
    if (feed.id === id && offset < 0 && copy >= 1 && copy <= size) offset = total + copy;
    total += size;
  }
  return offset > 0 && total > 1 ? { index: offset, count: total } : undefined;
}
