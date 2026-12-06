import { imageOptionSupport, type ImageOptionValues } from './imageOptionSupport';
import { nodeImageOptionView } from './nodeImageOptions';
import { kieSizeForModel } from '../../../lib/kie/options';
import { migrateOptionValues, type MigrationChange } from '../../../shared/capability/migrate';
import type { WorkflowDraft } from '../store/storeDomainTypes';
import { useAppStore } from '../store/useAppStore';
import type { Provider } from '../types';

/**
 * A model change made in the node inspector. The node's stored values move to what the new model takes
 * (shared/capability/migrate.ts), and the model and the values land in one graph-history entry, so a single undo
 * brings them back together (G17).
 *
 * Restoring, rendering or running a graph never calls this: `nodeImageOptionView` reads the stored values as they are and
 * the input check decides before a run. Returns one entry per value that moved, for the notice next to the select.
 */
export function changeNodeModel(id: string, value: string, nextProvider?: Provider): MigrationChange[] {
  const state = useAppStore.getState();
  const node = state.graphNodes.find((entry) => entry.id === id);
  if (!node || node.data.status === 'pending' || node.data.status === 'reconciling') return [];
  // Picking the model the node already stores changes nothing, not even the history.
  const provider = nextProvider ?? (node.data.provider || state.provider);
  if ((node.data.model ?? null) === (value || null) && provider === (node.data.provider || state.provider)) return [];
  const view = nodeImageOptionView(node.data, state);
  // An empty pick follows the store's model, and the video lane the view reads is the video lane here too.
  const toModel = value || state.imageModel;
  const toSpec = imageOptionSupport(provider, node.data.video || node.data.videoContinuity ? '' : toModel, view.values.imageToolModel).spec;
  // The node's own size wins over the lane default; the draft holds the rest of the options.
  const size = node.data.size ?? view.values.size;
  const migrated = migrateOptionValues(view.support.spec, toSpec, { ...view.values, size });
  const { changes } = migrated;
  let { values } = migrated;
  // A KIE size names its model by prefix and is read against that model's table, so a pick between KIE models respells it (and keeps
  // a background the new model takes only at a lower tier); left as it was, the run would drop the size and generate 1:1 at 1K.
  const kie = provider === 'kie' && values.size !== undefined ? kieSizeForModel(values.size, toModel) : null;
  const respelled = kie !== null && kie.size !== values.size;
  if (kie !== null && respelled) values = { ...values, size: kie.size };
  if (kie?.tier) {
    // One tier entry per pick: a tier the migration already moved carries on to where it ended.
    const earlier = changes.find((change) => change.field === 'tier');
    if (earlier) earlier.to = kie.tier.to;
    else changes.push({ field: 'tier', from: kie.tier.from, to: kie.tier.to });
  }
  const movedSize = (respelled || changes.some((change) => change.field === 'ratio' || change.field === 'tier')) && values.size !== undefined;
  state.recordGraphHistory('node-model-change');
  useAppStore.setState({ graphNodes: state.graphNodes.map((entry) => entry.id === id ? { ...entry, data: {
    ...entry.data,
    ...(nextProvider === undefined ? {} : { provider: nextProvider }),
    model: value || null,
    // Only a ratio or tier that really moved rewrites the size; a model's own spelling of the same tier is not a move (migrate.ts).
    ...(movedSize ? { size: values.size } : {}),
    // No moves: the model changes alone and no draft is created for it.
    ...(changes.length === 0 && !respelled ? {} : { workflowDraft: nextDraft(node.data.workflowDraft, view.values, values, state.promptMode) }),
  } } : entry) });
  useAppStore.getState().scheduleGraphSave();
  return changes;
}

/** A translator, so the notice reads in the user's language without this module importing the dictionary. */
export type Translator = (key: string, vars?: Record<string, string | number>) => string;

/** The qualities the dictionary labels; a value outside them (a lane's own `auto`) reads as it is stored. */
const LABELLED_QUALITIES = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

/** The field's own name in the user's language, as a literal chain the dictionary check can follow. */
function fieldLabel(t: Translator, field: MigrationChange['field']): string {
  return field === 'quality' ? t('workflow.modelChangeQuality')
    : field === 'format' ? t('workflow.modelChangeFormat')
    : field === 'ratio' ? t('workflow.modelChangeRatio')
    : t('workflow.modelChangeTier');
}
function valueLabel(t: Translator, field: MigrationChange['field'], value: string): string {
  return field === 'quality' && (LABELLED_QUALITIES as readonly string[]).includes(value) ? t(`quality.${value}Label`) : value;
}
/** One move, as the notice lists it: `품질 높음 → 사용 안 함`. */
export function modelChangeText(t: Translator, change: MigrationChange): string {
  return t('workflow.modelChangePair', {
    field: fieldLabel(t, change.field),
    from: valueLabel(t, change.field, change.from),
    to: change.to === null ? t('workflow.modelChangeDropped') : valueLabel(t, change.field, change.to),
  });
}
/** The whole one-line notice under the select; '' when nothing moved, so the caller renders nothing. */
export function modelChangeNotice(t: Translator, changes: readonly MigrationChange[]): string {
  if (changes.length === 0) return '';
  return t('workflow.modelChangeNote', { changes: changes.map((change) => modelChangeText(t, change)).join(', ') });
}

/** The values a pick may have moved, as `migrateOptionValues` returns them: a dropped key is absent. */
type MovedValues = { quality?: string | undefined; format?: string | undefined; size?: string | undefined };

/** The draft with the moved quality, format and size; the shape `updateNodeImageOption` builds when the node has no draft. */
function nextDraft(
  draft: WorkflowDraft | undefined,
  current: ImageOptionValues,
  values: MovedValues,
  promptMode: WorkflowDraft['promptMode'],
): WorkflowDraft {
  const requestOptions: ImageOptionValues = { ...current };
  for (const field of ['quality', 'format'] as const) {
    // A key the migration dropped leaves the options too; the vocabulary check already passed for one it kept.
    if (field in values) Object.assign(requestOptions, { [field]: values[field] });
    else delete requestOptions[field];
  }
  if (values.size !== undefined) requestOptions.size = values.size;
  return draft
    ? { ...draft, requestOptions }
    : { version: 1, presetIds: [], insertedPrompts: [], promptMode, requestOptions };
}
