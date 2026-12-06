/**
 * The shelf tab keeps an asset another screen asked for (a double-pressed element node) even when a reload drops it from the
 * list. That copy must go once the asset is deleted or once another asset becomes current, or the viewer keeps showing it.
 */
export function overrideOutlived(
  override: { readonly id: string } | null,
  selectedId: string | null,
  lastDeletedId: string | null,
): boolean {
  if (!override || !selectedId) return false;
  return override.id === lastDeletedId || override.id !== selectedId;
}
