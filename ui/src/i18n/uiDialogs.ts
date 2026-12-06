/**
 * The words of the dialogs that the redesign settles (plan v2 P4 B2b). Most dialog sentences stay in the four dictionaries under the keys
 * they always had; what is here is what the dictionaries do not hold: the names of the lanes the readiness dialog lists. They are product
 * names, not sentences, so one record serves every language. A product build names the account ("ChatGPT"), not the route it logs in by.
 */

/** Short readiness-facts label per lane. Exhaustive on purpose: a newly registered lane (nai) must never silently render "GPT API". */
export const uiDialogsLaneLabels: Readonly<Record<string, string>> = {
  oauth: "ChatGPT",
  api: "GPT API",
  grok: "Grok OAuth",
  "grok-api": "Grok API",
  agy: "Gemini",
  "gemini-api": "Gemini API",
  atlascloud: "Atlas Cloud",
  minimax: "MiniMax",
  nai: "NovelAI",
  comfy: "ComfyUI",
};
