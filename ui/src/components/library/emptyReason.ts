/** What the results tab says when there is nothing to show, and what its count means. Kept apart from the components for tests. */

export type EmptyReason = "none" | "filter" | "favorites" | "edited" | "scope" | "sessions";

export interface EmptyFacts {
  /** The app knows of at least one result at all, before any filter or range. */
  readonly hasAny: boolean;
  /** The current range holds a result before the text and favourites filters. Without it, lifting a filter cannot help. */
  readonly rangeHasAny: boolean;
  /** The text filter in effect: the session view ignores the search box, so it passes an empty one. */
  readonly query: string;
  readonly favoritesOnly: boolean;
  /** The "edited versions only" filter is in effect (the date view). */
  readonly editedOnly?: boolean;
  /** The by-session list is limited to the current session. */
  readonly scopeLimited: boolean;
  readonly bySession: boolean;
}

/** Why the list is empty. An empty range is named first, since no filter lifts it; a filter that is in effect comes before a range that has results. */
export function emptyReason(facts: EmptyFacts): EmptyReason {
  if (!facts.hasAny) return "none";
  if (facts.scopeLimited && !facts.rangeHasAny) return "scope";
  if (facts.query.trim()) return "filter";
  if (facts.editedOnly) return "edited";
  if (facts.favoritesOnly) return "favorites";
  return facts.bySession ? "sessions" : "filter";
}

export interface CountFacts {
  readonly filtered: boolean;
  readonly scopeLimited: boolean;
}

/** What the header's count counts: every result, the results a filter leaves, or the ones of the current session. */
export function countKind(facts: CountFacts): "all" | "filtered" | "scope" {
  if (facts.filtered) return "filtered";
  return facts.scopeLimited ? "scope" : "all";
}
