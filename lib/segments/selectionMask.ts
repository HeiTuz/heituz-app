import sharp from 'sharp';
import { SEGMENT_EDGE_PIXELS, type SegmentSelection } from '../../shared/segments/selection.js';
import { MASKED_EDIT_MAX_PIXELS } from '../maskedEditComposite.js';
import { readSegmentBytes } from './promote.js';
import { countInside, featherRegion, growRegion, placeAlpha } from './selectionRaster.js';
import { readManifest, segmentSource, type Manifest } from './storage.js';

/**
 * Turns a selection into the three things an edit needs, all made on the server from the library file itself, so the picture
 * that is edited is the one the cut-outs belong to:
 *  - `sourcePng`: the original with its EXIF turn applied, as a PNG;
 *  - `providerMask`: the area to edit as an OpenAI-style mask (alpha 0 = edit, opaque = keep), hard-edged, at the original's size;
 *  - `compositeMask`: the same area with a soft edge as a keep mask (alpha 255 = keep), used to blend the result back.
 * Every refusal happens here, before any provider is called.
 */
export class SelectionError extends Error {
  constructor(readonly code: string, readonly status: number, message: string) { super(message); }
}
export interface SelectionMasks {
  readonly sourceHash: string;
  readonly indexes: readonly number[];
  readonly names: readonly string[];
  readonly width: number;
  readonly height: number;
  readonly sourcePng: Buffer;
  readonly providerMask: Buffer;
  readonly compositeMask: Buffer;
  /** Share of the picture that is edited (the grown area), 0..1. */
  readonly editedFraction: number;
  readonly framePixels: { readonly width: number; readonly height: number };
}
export interface SelectionOptions {
  /** Leading folders of the library that never hold an editable picture (the cut-outs, the bin). */
  readonly excludedFolders: readonly string[];
}

/** The folders an excluded name can be reached through, whatever the spelling: `./.trash/x`, `a//b`, `.TRASH/x` (the library's disk ignores case). */
const firstFolder = (path: string): string => (path.split(/[\\/]/).find(part => part !== '' && part !== '.') ?? '').toLowerCase();

async function resolveSource(root: string, selection: SegmentSelection, options: SelectionOptions) {
  const excluded = options.excludedFolders.map(name => name.toLowerCase());
  const invalid = () => new SelectionError('SELECTION_SOURCE_INVALID', 400, 'The selection source is not an editable library image');
  if (!selection.source || excluded.includes(firstFolder(selection.source))) throw invalid();
  let source;
  try { source = await segmentSource(root, selection.source); } catch (error) {
    const code = error instanceof Error && 'code' in error ? String(error.code) : '';
    if (code === 'SEGMENT_SOURCE_NOT_FOUND') throw new SelectionError('SELECTION_SOURCE_NOT_FOUND', 404, 'The selection source is not in the library');
    if (code === 'SEGMENT_INVALID_FILENAME') throw invalid();
    throw error;
  }
  // Where the file really is: a folder inside the library that links to the bin or the cut-outs is no way around the check above.
  if (excluded.includes(firstFolder(source.relative))) throw invalid();
  const meta = await sharp(source.bytes, { limitInputPixels: 100_000_000 }).metadata().catch(() => null);
  const size = meta?.autoOrient;
  if (!size?.width || !size.height) throw new SelectionError('SELECTION_SOURCE_INVALID', 400, 'The selection source is not an image');
  if (size.width * size.height > MASKED_EDIT_MAX_PIXELS) throw new SelectionError('SELECTION_SOURCE_TOO_LARGE', 400, 'The image is too large for a partial edit');
  return { ...source, width: size.width, height: size.height };
}

function chosenSegments(manifest: Manifest | null, indexes: readonly number[]) {
  if (!manifest) throw new SelectionError('SEGMENT_NOT_FOUND', 404, 'This image has no cut-outs yet');
  const wanted = [...new Set(indexes)].sort((a, b) => a - b);
  if (!wanted.length) throw new SelectionError('SELECTION_EMPTY', 400, 'Nothing is selected');
  const chosen = wanted.map(index => manifest.segments.find(item => item.index === index));
  if (chosen.some(item => !item)) throw new SelectionError('SEGMENT_NOT_FOUND', 404, 'A selected cut-out does not exist');
  const items = chosen as Manifest['segments'];
  if (!manifest.frame || !manifest.placementVersion || items.some(item => !item.place)) {
    throw new SelectionError('SEGMENT_NOT_PLACED', 409, 'A selected cut-out has no known position in the picture');
  }
  return { items, frame: manifest.frame };
}

/** The chosen cut-outs drawn at their positions on the frame's grid (255 inside). */
async function drawRegion(root: string, hash: string, items: Manifest['segments'], frame: { width: number; height: number }): Promise<Uint8Array> {
  const canvas = new Uint8Array(frame.width * frame.height);
  for (const item of items) {
    const { data } = await sharp(await readSegmentBytes(root, hash, item.file), { limitInputPixels: 25_000_000 }).ensureAlpha().extractChannel('alpha')
      .raw().toBuffer({ resolveWithObject: true });
    placeAlpha(canvas, frame.width, frame.height, data, item.width, item.height, item.place!.x, item.place!.y);
  }
  return canvas;
}

/** Bilinear enlargement of a one-channel map: unlike lanczos it cannot ring, and a zero stays zero one pixel past its neighbours. */
async function enlarge(map: Uint8Array, from: { width: number; height: number }, to: { width: number; height: number }): Promise<Uint8Array> {
  if (from.width === to.width && from.height === to.height) return map;
  const out = await sharp(map, { raw: { width: from.width, height: from.height, channels: 1 } })
    .resize(to.width, to.height, { fit: 'fill', kernel: 'linear' }).extractChannel(0).raw().toBuffer(); // a grey resize comes back as 3 channels
  return new Uint8Array(out.buffer, out.byteOffset, out.length);
}

/** RGBA (black) with the alpha taken from `alpha(value)`, as a PNG. */
function maskPng(map: Uint8Array, width: number, height: number, alpha: (value: number) => number): Promise<Buffer> {
  const rgba = Buffer.alloc(map.length * 4);
  for (let i = 0; i < map.length; i += 1) rgba[i * 4 + 3] = alpha(map[i]!);
  return sharp(rgba, { raw: { width, height, channels: 4 } }).png({ compressionLevel: 6 }).toBuffer();
}

export async function buildSelectionMasks(root: string, selection: SegmentSelection, options: SelectionOptions): Promise<SelectionMasks> {
  const source = await resolveSource(root, selection, options);
  const { items, frame } = chosenSegments(await readManifest(root, source.hash), selection.indexes);
  const drawn = await drawRegion(root, source.hash, items, frame);
  const { grow, feather } = SEGMENT_EDGE_PIXELS[selection.edge];
  // The edited area is the chosen cut-outs grown by `grow`, so the edit has room past their outline. When the outside is edited, the cut-outs are
  // what must stay: growing the edited area would eat into them, so the growth goes to the cut-outs instead (a margin that stays as it was) and
  // the rest is edited. The fade is measured in squares and the margin in circles, so at a corner the margin is `grow / sqrt 2` squares wide; it
  // is widened until the fade and one pixel of the enlargement's interpolation still stay inside it (only the narrow step needs this).
  const margin = selection.invert ? Math.max(grow, Math.ceil((feather + 1) * Math.SQRT2)) : grow;
  const around = growRegion(drawn, frame.width, frame.height, margin);
  const grown = selection.invert ? around.map(value => 255 - value) : around;
  if (countInside(grown) === 0) throw new SelectionError('SELECTION_EMPTY', 400, 'The selection covers no pixels');
  const full = { width: source.width, height: source.height };
  const hard = await enlarge(grown, frame, full), soft = await enlarge(featherRegion(grown, frame.width, frame.height, feather), frame, full);
  // One after another: each mask is a full-size RGBA buffer before it is a PNG, and an image can be 16 million pixels.
  const sourcePng = await sharp(source.bytes, { limitInputPixels: MASKED_EDIT_MAX_PIXELS }).rotate().png().toBuffer();
  const providerMask = await maskPng(hard, full.width, full.height, value => (value >= 128 ? 0 : 255));
  const compositeMask = await maskPng(soft, full.width, full.height, value => 255 - value);
  const manifestNames = items.map(item => item.name);
  return { sourceHash: source.hash, indexes: items.map(item => item.index), names: manifestNames, ...full, sourcePng, providerMask, compositeMask,
    editedFraction: Math.round((countInside(grown) / grown.length) * 1e4) / 1e4, framePixels: { ...frame } };
}
