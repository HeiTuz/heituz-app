import type { GenerateItem } from '../types';
import type { SavedCanvasAnnotations } from '../types/canvas';
import { CANVAS_CONNECTION_KEY } from '../store/persistenceRegistry';

export interface CanvasConnectionReceipt {
  sourceFilename: string;
  item: GenerateItem;
  snapshot: SavedCanvasAnnotations;
  annotationOnly: boolean;
  baked: boolean;
}
const active = new Map<string, Promise<GenerateItem>>();
const memory = new Map<string, CanvasConnectionReceipt>();
function journal(): Record<string, CanvasConnectionReceipt> {
  const raw = localStorage.getItem(CANVAS_CONNECTION_KEY);
  if (!raw) return Object.create(null) as Record<string, CanvasConnectionReceipt>;
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('canvas_receipt_invalid');
  return Object.assign(Object.create(null), parsed) as Record<string, CanvasConnectionReceipt>;
}
export function pendingCanvasConnection(filename: string): CanvasConnectionReceipt | null {
  const retained = memory.get(filename);
  if (retained) return retained;
  const receipts = journal();
  const receipt = memory.get(filename) ?? receipts[filename]
    ?? Object.values(receipts).find(entry => entry.item?.filename === filename);
  if (!receipt) return null;
  if ((receipt.sourceFilename !== filename && receipt.item?.filename !== filename) || !receipt.item?.filename || !receipt.snapshot
    || !Array.isArray(receipt.snapshot.paths) || !Array.isArray(receipt.snapshot.boxes)
    || !Array.isArray(receipt.snapshot.memos) || typeof receipt.baked !== "boolean"
    || typeof receipt.annotationOnly !== "boolean") throw new Error('canvas_receipt_invalid');
  return receipt;
}
function retain(receipt: CanvasConnectionReceipt) {
  memory.set(receipt.sourceFilename, receipt);
  const items = journal();
  items[receipt.sourceFilename] = receipt;
  localStorage.setItem(CANVAS_CONNECTION_KEY, JSON.stringify(items));
}
function complete(filename: string) {
  const items = journal();
  delete items[filename];
  localStorage.setItem(CANVAS_CONNECTION_KEY, JSON.stringify(items));
  memory.delete(filename);
}
interface ConnectionSteps {
  sourceFilename: string;
  save: () => Promise<CanvasConnectionReceipt>;
  bake: (receipt: CanvasConnectionReceipt) => Promise<GenerateItem>;
  connect: (receipt: CanvasConnectionReceipt) => Promise<void>;
}
async function resume(steps: ConnectionSteps): Promise<GenerateItem> {
  let receipt = pendingCanvasConnection(steps.sourceFilename);
  if (!receipt) {
    // Fail before writing an image if the journal cannot be persisted.
    localStorage.setItem(CANVAS_CONNECTION_KEY, JSON.stringify(journal()));
    receipt = await steps.save();
    // Store filenames/metadata only: image bytes remain in the existing files.
    receipt = { ...receipt, item: { ...receipt.item,
      image: `/generated/${encodeURIComponent(receipt.item.filename!)}`,
      thumb: undefined, url: `/generated/${encodeURIComponent(receipt.item.filename!)}` } };
    retain(receipt);
  }
  if (!receipt.baked) {
    const item = await steps.bake(receipt);
    receipt = { ...receipt, item: { ...item, image: receipt.item.image, thumb: undefined }, baked: true };
    retain(receipt);
  }
  await steps.connect(receipt);
  complete(receipt.sourceFilename);
  return receipt.item;
}
export function saveOrReconnectCanvas(steps: ConnectionSteps): Promise<GenerateItem> {
  const pending = active.get(steps.sourceFilename);
  if (pending) return pending;
  const work = resume(steps).finally(() => active.delete(steps.sourceFilename));
  active.set(steps.sourceFilename, work);
  return work;
}
