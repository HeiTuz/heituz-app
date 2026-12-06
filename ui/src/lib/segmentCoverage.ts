/**
 * How much of the picture some cut-outs cover together, from the shapes already read for picking. Adding the cut-outs' shares up would
 * count a woman and her nose twice, so the union is measured on a coarse grid laid over the frame: each cell asks every chosen cut-out
 * whether it holds that point. The answer is an estimate (the server works on the real shapes and grows them by the edge), but it is
 * the same kind of estimate whatever overlaps, which a sum is not.
 */
import { isSolidAt, type AlphaGrid } from "./segmentAlpha";
import type { PlacedSegmentItem, SegmentFrame } from "./segmentSelection";

/** Cells on the longer side of the frame. 128 puts a cell at 8 px of the 1024 px frame. */
export const COVERAGE_CELLS = 128;

/**
 * The share (0..1) of the frame that the chosen cut-outs cover together, or null while the shape of one of them has not been read yet
 * (or the cut-out has no position): a number that leaves a piece out would be wrong in the direction that blocks or misleads.
 */
export function selectionCoverage(
  chosen: readonly PlacedSegmentItem[], frame: SegmentFrame, grids: ReadonlyMap<number, AlphaGrid>, cells = COVERAGE_CELLS,
): number | null {
  if (!chosen.length) return 0;
  const shapes = [];
  for (const item of chosen) {
    const grid = grids.get(item.index);
    if (!grid || !item.place) return null;
    shapes.push({ item, grid, place: item.place });
  }
  const scale = cells / Math.max(frame.width, frame.height), columns = Math.max(1, Math.round(frame.width * scale)), rows = Math.max(1, Math.round(frame.height * scale));
  let covered = 0;
  for (let row = 0; row < rows; row += 1) {
    const y = ((row + 0.5) / rows) * frame.height;
    for (let column = 0; column < columns; column += 1) {
      const x = ((column + 0.5) / columns) * frame.width;
      if (shapes.some(({ item, grid, place }) => isSolidAt(grid, (x - place.x) / item.width, (y - place.y) / item.height))) covered += 1;
    }
  }
  return covered / (columns * rows);
}
