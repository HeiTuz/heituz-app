/** A fragment the user inserted before or after the main text of a prompt (a preset, a saved snippet). */
export interface InsertedPromptLike {
  readonly text: string;
  readonly placement?: "before" | "after" | undefined;
}

/**
 * The prompt a node writes: inserted fragments before the main text, the main text, inserted fragments after it, each
 * trimmed and joined by a blank line. Used by the app to show it and by the engine to build it - one rule, one place.
 */
export function composePrompt(mainPrompt: string, insertedPrompts: readonly InsertedPromptLike[]): string {
  const before = insertedPrompts.filter((prompt) => prompt.placement !== "after");
  const after = insertedPrompts.filter((prompt) => prompt.placement === "after");
  return [...before.map((prompt) => prompt.text.trim()).filter(Boolean), mainPrompt.trim(),
    ...after.map((prompt) => prompt.text.trim()).filter(Boolean)].filter(Boolean).join("\n\n");
}
