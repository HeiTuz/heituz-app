import type { AppState, GraphNode, GraphEdge } from '../store/storeTypes';
import { MpwError } from '../../../lib/mpw/service';
import { validateMpwReferences, type MpwReference } from '../../../lib/mpw/references';
import { collectElementInputs } from './nodeElementInputs';
import { getAssetById } from './api-assets';
import { elementReferenceFilenames } from './elementCatalog';
import { assetMediaUrl } from './assetPreview';
import { fetchAsDataUrl } from './image';
import { referencePathsOf } from '../../../shared/workflow/referencePaths';

export function classicReferenceSignature(s: AppState): string {
  return JSON.stringify([s.referenceImages, s.selectedElementIds, s.trayItems]);
}

export function workflowReferenceSignature(nodes: readonly GraphNode[], edges: readonly GraphEdge[], target: string): string {
  const elements = collectElementInputs([...nodes], [...edges], [target]);
  const incoming = edges.filter(e => e.target === target && e.targetHandle !== 'prompt-in');
  const ids = new Set([target, ...incoming.map(e => e.source), ...elements.map(e => e.nodeId)]);
  return JSON.stringify([incoming, nodes.filter(n => ids.has(n.id)).map(n => [n.id, n.type, n.data.referenceImages, n.data.imageUrl,
    (n.data as Record<string, unknown>).elementId, (n.data as Record<string, unknown>).elementName,
    (n.data as Record<string, unknown>).missing, (n.data as Record<string, unknown>).referencePaths])]);
}

function images(values: readonly string[], role = 'reference'): MpwReference[] {
  return values.map((dataUrl, index) => ({ dataUrl, role, name: `Reference ${index + 1}` }));
}

async function elementReferences(id: string, signal: AbortSignal): Promise<MpwReference[]> {
  signal.throwIfAborted();
  const { asset } = await getAssetById(id);
  signal.throwIfAborted();
  const files = elementReferenceFilenames(asset);
  if (asset.kind !== 'element' || !files.length) throw new MpwError('MPW_INVALID_REFERENCE', 'The element has no usable reference images.');
  const refs: MpwReference[] = [];
  for (const file of files) {
    const dataUrl = await fetchAsDataUrl(assetMediaUrl(file));
    signal.throwIfAborted();
    refs.push({ dataUrl, role: 'element-reference', name: asset.name, ...(asset.notes?.trim() ? { notes: asset.notes } : {}) });
  }
  return refs;
}

/** Attachment tags remain tied to their original array position, including duplicates. */
export async function classicMpwReferences(s: AppState, signal: AbortSignal): Promise<MpwReference[]> {
  const attachments = (s.trayItems ?? []).filter(item => item.kind === 'attachment');
  const refs = images(s.referenceImages).map((ref, index) => {
    const item = attachments[index];
    return item?.kind === 'attachment' && item.source.dataUrl === ref.dataUrl ? { ...ref, name: item.tag } : ref;
  });
  validateMpwReferences(refs);
  for (const id of s.selectedElementIds ?? []) refs.push(...await elementReferences(id, signal));
  return validateMpwReferences(refs);
}

/** Target attachments, connected parent images, then upstream Elements; never drop an unreadable source. */
export async function workflowMpwReferences(nodes: readonly GraphNode[], edges: readonly GraphEdge[], target: string, signal: AbortSignal): Promise<MpwReference[]> {
  const refs = images(nodes.find(n => n.id === target)?.data.referenceImages ?? []);
  validateMpwReferences(refs);
  for (const edge of edges.filter(e => e.target === target && e.targetHandle !== 'prompt-in')) {
    const node = nodes.find(n => n.id === edge.source);
    if (node?.type === 'elementReferenceNode' || node?.data.nodeType === 'element-reference') continue;
    if (!node?.data.imageUrl) throw new MpwError('MPW_INVALID_REFERENCE', 'The connected source image is missing.');
    const url = node.data.imageUrl;
    if (!url.startsWith('data:') && !url.startsWith('/generated/')) throw new MpwError('MPW_INVALID_REFERENCE', 'The source image path is not supported.');
    const dataUrl = url.startsWith('data:') ? url : await fetchAsDataUrl(url);
    signal.throwIfAborted();
    refs.push({ dataUrl, role: 'parent-image', name: `Parent image ${refs.length + 1}` });
  }
  for (const element of collectElementInputs([...nodes], [...edges], [target])) {
    if (element.referencePaths !== undefined) {
      const paths = referencePathsOf(element.referencePaths);
      if (element.missing || !paths) throw new MpwError('MPW_INVALID_REFERENCE', 'The loaded images cannot be resolved.');
      for (const file of paths) {
        signal.throwIfAborted();
        const dataUrl = await fetchAsDataUrl(assetMediaUrl(file));
        signal.throwIfAborted();
        refs.push({ dataUrl, role: 'reference', name: element.name });
      }
      continue;
    }
    if (element.missing || !element.elementId) throw new MpwError('MPW_INVALID_REFERENCE', 'The element reference cannot be resolved.');
    refs.push(...await elementReferences(element.elementId, signal));
  }
  return validateMpwReferences(refs);
}

/** Persist only a digest in the reuse context, never base64 or the raw request. */
export async function mpwReferenceDigest(references: readonly MpwReference[]): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(references)));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}
