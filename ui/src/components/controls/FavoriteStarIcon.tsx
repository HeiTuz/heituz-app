import { IconFrame } from "../icons/MenuIcons";
import { PhosphorIcon, type PhosphorWeight } from "../icons/PhosphorIcon";
import { phosphorPaths } from "../icons/phosphorPaths";

// The regular star is its outline: an outer silhouette plus a hole. The filled star is the silhouette alone (the path up to its first Z),
// so a favourite reads as a solid star and not only as a different colour (CSS cannot fill the hole: the icon frame sets its own fill inline).
const STAR_REGULAR = phosphorPaths.star.regular;
const STAR_FILLED = STAR_REGULAR.slice(0, STAR_REGULAR.indexOf("Z") + 1);

/**
 * The single source of truth for the favorite star artwork.
 *
 * Both the overlay button (FavoriteStarButton, absolutely positioned on tiles) and the
 * inline list/dialog toggles render this, so the star can never drift into two shapes.
 * Sizing comes from CSS on the parent; `filled` is the favourite state (a solid star), not a style.
 */
export function FavoriteStarIcon({ size = 24, weight, filled = false }: { size?: number; weight?: PhosphorWeight; filled?: boolean } = {}) {
  if (filled) return <IconFrame size={size} weight={weight}><path d={STAR_FILLED} /></IconFrame>;
  return <PhosphorIcon name="star" size={size} weight={weight} />;
}
