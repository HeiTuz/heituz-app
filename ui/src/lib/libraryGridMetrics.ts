/**
 * The library's grids on a phone (800px and narrower): a wall of squares, three to a row, edge to edge, like a photo app's. From
 * `TABLET_MIN_WIDTH` up to 800px (a tablet, 768px being the one checked) the same wall holds `TABLET_COLUMNS` to a row. The
 * two virtual lists (results, shelf) place their rows from these numbers, so `styles/library-mobile-grid.css` says the same
 * (`tests/library-mobile-grid-contract.test.ts` keeps the two together).
 */

export const PHONE_COLUMNS = 3;
/** Squares per row on a tablet (`TABLET_MIN_WIDTH` to 800px, plan section 9 item 28). */
export const TABLET_COLUMNS = 4;
/** The width from which the mobile wall switches from `PHONE_COLUMNS` to `TABLET_COLUMNS`; `library-mobile-grid.css` uses the same number. */
export const TABLET_MIN_WIDTH = 600;
export const TABLET_QUERY = `(min-width: ${TABLET_MIN_WIDTH}px)`;
/** Space between tiles, in px. */
export const PHONE_GAP = 3;
/** Height of a date-group header in the results list, in px. */
export const PHONE_HEADER = 36;

/** How many squares a mobile-layout row holds: a tablet-wide screen gets one more than a phone. */
export function wallColumns(tablet: boolean): number {
  return tablet ? TABLET_COLUMNS : PHONE_COLUMNS;
}

/** The side of one square when a row of `width` px holds `columns` of them. */
export function phoneTileSide(width: number, columns: number = PHONE_COLUMNS): number {
  return (width - PHONE_GAP * (columns - 1)) / columns;
}

/** The height one row takes in the virtual list: the square and the gap under it. */
export function phoneRowSize(width: number, columns: number = PHONE_COLUMNS): number {
  return phoneTileSide(width, columns) + PHONE_GAP;
}
