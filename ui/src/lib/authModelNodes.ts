import type { MpwEngine } from '../../../lib/mpw/service';
export const AUTH_MODEL_NAMES: Record<MpwEngine, string> = { codex: 'Codex', claude: 'Claude', grok: 'Grok' };

/** A saved account-model node carries `authModelNode: true`; new nodes use plain MPW. */
export function promptCommandData(command: string | undefined) {
  if (command === 'text-input') return { nodeType: 'text-input' as const };
  // A node created here is one the user wired up, so it is on: no `mpwEnabled` field at all (absent means on).
  if (command === 'mpw') return { nodeType: 'mpw' as const };
  return null;
}
