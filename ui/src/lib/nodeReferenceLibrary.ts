import type { HistoryItem } from "./api-history";
import type { AssetItem } from "../store/storeTypes";
import { referencePathsOf } from "../../../shared/workflow/referencePaths";

/** A single selectable reference card for the image-load node's library view. */
export type NodeReferenceChoice = {
  readonly id: string;
  readonly name: string;
  readonly thumbnail: string;
  readonly paths: readonly string[];
  readonly elementId?: string;
};

const GENERATED_PREFIX = "/generated/";

function generatedUrl(subPath: string): string {
  return GENERATED_PREFIX + subPath.split("/").map(encodeURIComponent).join("/");
}

function safeGeneratedSubPath(value: string | null | undefined): string | null {
  if (typeof value !== "string" || !value.startsWith(GENERATED_PREFIX)) return null;
  const sub = value.slice(GENERATED_PREFIX.length);
  return referencePathsOf([sub]) !== null ? sub : null;
}

function pathsKey(paths: readonly string[]): string {
  return JSON.stringify(paths);
}

function pushUnique(choices: NodeReferenceChoice[], choice: NodeReferenceChoice, seen: Set<string>): void {
  const key = pathsKey(choice.paths);
  if (seen.has(key)) return;
  seen.add(key);
  choices.push(choice);
}

/** Reference cards from history items: raster images only, one card per path list. */
export function historyReferenceChoices(items: readonly HistoryItem[]): NodeReferenceChoice[] {
  const choices: NodeReferenceChoice[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (item.mediaType === "video") continue;
    const validated = referencePathsOf([item.filename]);
    const filename = validated?.[0];
    if (filename === undefined) continue;
    const thumbSub = safeGeneratedSubPath(item.thumb);
    const thumbSource = thumbSub ?? filename;
    pushUnique(
      choices,
      {
        id: filename,
        name: filename,
        thumbnail: generatedUrl(thumbSource),
        paths: [filename],
      },
      seen,
    );
  }
  return choices;
}

/** Reference cards from stored assets: image filePath or a complete element ref set (1-6). */
export function assetReferenceChoices(items: readonly AssetItem[]): NodeReferenceChoice[] {
  const choices: NodeReferenceChoice[] = [];
  const seen = new Set<string>();
  for (const asset of items) {
    if (asset.kind === "image") {
      const filePath = asset.filePath;
      if (typeof filePath !== "string" || referencePathsOf([filePath]) === null) continue;
      pushUnique(
        choices,
        {
          id: asset.id,
          name: asset.name,
          thumbnail: generatedUrl(filePath),
          paths: [filePath],
        },
        seen,
      );
      continue;
    }
    if (asset.kind !== "element") continue;
    const paths = referencePathsOf(asset.metadata?.refs);
    const first = paths?.[0];
    if (paths === null || first === undefined) continue;
    pushUnique(
      choices,
      {
        id: asset.id,
        name: asset.name,
        thumbnail: generatedUrl(first),
        paths,
        elementId: asset.id,
      },
      seen,
    );
  }
  return choices;
}
