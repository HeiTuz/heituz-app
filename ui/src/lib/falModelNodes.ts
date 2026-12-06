import type { NodeCommandDescriptor } from '../components/node-canvas/NodeCommandPalette';
import type { ImageNodeData } from '../store/storeTypes';

export const FAL_NODE_MODELS = [
  { model: 'seedream-5-5', name: 'Seedream 5.5' },
] as const;

/** The size a new node of a fal model starts at: 1:1 at 1K, and Seedream 5.5 at 1.5K (the same price band as 1K). */
export const falNodeDefaultSize = (model: string): string => model === 'seedream-5-5' ? 'fal:1:1:1.5K' : 'fal:1:1:1K';

export function falNodeData(command: string | undefined): Partial<ImageNodeData> | null {
  const entry = FAL_NODE_MODELS.find(item => command === `fal-${item.model}`);
  if (!entry) return null;
  return { provider: 'fal', model: entry.model, size: falNodeDefaultSize(entry.model), workflowDraft: {
    version: 1, presetIds: [], insertedPrompts: [], promptMode: 'direct',
    requestOptions: { quality: 'medium', format: 'png', size: falNodeDefaultSize(entry.model) },
  } };
}

export const FAL_NODE_COMMANDS: readonly NodeCommandDescriptor[] = FAL_NODE_MODELS.map(entry => ({
  type: `fal-${entry.model}`, label: entry.name, description: 'Credits', category: 'generate', billing: 'fal',
  keywords: ['fal', entry.model, entry.name],
  inputPorts: [{ id: 'image-input', type: 'image' }, { id: 'prompt-input', type: 'prompt' }],
  outputPorts: [{ id: 'image-output', type: 'image' }, { id: 'images', type: 'images' }],
  createData: () => falNodeData(`fal-${entry.model}`) ?? {},
}));

/** Model identity is already saved as provider/model. Reading an older node adds no hashed input. */
export function falNodeLabel(t: (key: string) => string, model: string | null | undefined): string {
  switch (model) {
    case 'seedream-5-5': return t('settings.imageModel.falSeedream55');
    default: return model || t('settings.imageModel.falSeedream55');
  }
}
