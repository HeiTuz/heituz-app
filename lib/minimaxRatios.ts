// Aspect ratios accepted by the MiniMax image-generation API. Its own file with no imports: the model control table reads it
// in the renderer, which cannot take the adapter's node modules. `lib/minimaxImageAdapter.ts` re-exports it.
export const SUPPORTED_MINIMAX_RATIOS = ["1:1", "16:9", "4:3", "3:2", "2:3", "3:4", "9:16", "21:9"] as const;
