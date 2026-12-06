/**
 * Limits of the generation request path that the renderer reads too, so this file imports nothing (the renderer bundle cannot
 * take node modules). `lib/generationInputValidation.ts` re-exports it.
 */
export const MAX_GENERATION_PROMPT_CHARS = 32_000;
