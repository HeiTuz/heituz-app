/**
 * Text that came from outside the app (a model's name for a layer) made safe to show on a terminal and to pass on as a label: terminal escape
 * sequences go whole, any other control character (a newline included), the C1 controls and the characters that reorder what follows become a
 * space, and runs of spaces collapse. It does not judge what the words say; it only keeps them from being more than words.
 */
const ESCAPE_SEQUENCE = new RegExp("\\u001b(?:\\[[0-?]*[ -/]*[@-~]|\\][^\\u0007\\u001b]*(?:\\u0007|\\u001b\\\\)?|[@-Z\\\\-_])", "g");
const CONTROL = new RegExp("[\\u0000-\\u001f\\u007f-\\u009f\\u2028-\\u202e\\u2066-\\u2069]", "g");

export function plainText(value: string): string {
  return value.replace(ESCAPE_SEQUENCE, " ").replace(CONTROL, " ").replace(/ {2,}/g, " ").trim();
}
