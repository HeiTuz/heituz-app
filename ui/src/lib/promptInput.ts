import type { InsertedPrompt } from '../store/storeTypes';
import { composePrompt as compose } from '../../../shared/prompt/compose';
/** One rule for the prompt a node writes, shared with the engine (shared/prompt/compose.ts). */
export function composePrompt(mainPrompt:string,insertedPrompts:InsertedPrompt[]):string {
  return compose(mainPrompt,insertedPrompts);
}
