/** The dialog's candidate state moves, as pure functions: what a drop, a pick or a clear leaves behind. The hooks only call them. */

const SUPPORTED_FILE_RE = /\.(txt|md|markdown)$/i;

/** The dropped or chosen files the importer can read. */
export function supportedFiles<T extends { name: string }>(files: readonly T[]): T[] {
  return files.filter((file) => SUPPORTED_FILE_RE.test(file.name));
}

/** Previewed candidates are added to the list once: an id already there keeps its place and its first copy. */
export function mergeCandidates<T extends { id: string }>(prev: readonly T[], next: readonly T[]): T[] {
  const known = new Set(prev.map((candidate) => candidate.id));
  const merged = [...prev];
  for (const candidate of next) {
    if (!known.has(candidate.id)) merged.push(candidate);
  }
  return merged;
}

/** The preview shows the candidate already open, or the first one when none is. */
export function activeIdAfterMerge(current: string | null, merged: readonly { id: string }[]): string | null {
  return current ?? merged[0]?.id ?? null;
}

export function withSelection(prev: ReadonlySet<string>, id: string, checked: boolean): Set<string> {
  const next = new Set(prev);
  if (checked) next.add(id);
  else next.delete(id);
  return next;
}

export function selectionOfAll(candidates: readonly { id: string }[]): Set<string> {
  return new Set(candidates.map((candidate) => candidate.id));
}

/** What a commit sends: the candidates whose ids are selected, in list order. */
export function pickedCandidates<T extends { id: string }>(candidates: readonly T[], selected: ReadonlySet<string>): T[] {
  return candidates.filter((candidate) => selected.has(candidate.id));
}
