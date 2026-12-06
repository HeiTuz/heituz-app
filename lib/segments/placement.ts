import sharp from 'sharp';
import { CloudClientError } from '../cloud/client.js';
import { locateCrop, type LocateFailure, type SegmentPlace } from './locate.js';

/**
 * The picture the segmentation service was given, kept in the form the placement search needs. Cut-outs come back without a
 * position; the server, which made this exact frame, finds where each one sits in it.
 */
export interface SegmentFrame {
  /** What is sent to the service. */
  readonly dataUrl: string;
  /** Decoded size of the JPEG that is sent (after the EXIF turn and the 1024 px limit). */
  readonly width: number;
  readonly height: number;
  /** The decoded pixels of that JPEG, RGB. */
  readonly rgb: Buffer;
  /** The original's size after the EXIF turn: what the edit works on. */
  readonly source: { readonly width: number; readonly height: number };
}
export interface Placement {
  readonly place: SegmentPlace | null;
  /** Share of the frame the cut-out covers (opaque pixels over frame pixels). Absent when the cut-out could not be read. */
  readonly areaRatio?: number;
  readonly reason?: LocateFailure | 'unreadable';
}

const OPAQUE = 128;

/** The only place the frame is made: both the live request and a later re-creation for an old manifest use it. */
export async function segmentFrame(bytes: Buffer): Promise<SegmentFrame> {
  try {
    const meta = await sharp(bytes, { limitInputPixels: 100_000_000 }).metadata();
    const oriented = meta.autoOrient;
    if (!oriented.width || !oriented.height) throw new Error('no dimensions');
    const jpeg = await sharp(bytes, { limitInputPixels: 100_000_000 }).rotate()
      .resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' }).jpeg({ quality: 85 }).toBuffer();
    const { data, info } = await sharp(jpeg).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    return { dataUrl: `data:image/jpeg;base64,${jpeg.toString('base64')}`, width: info.width, height: info.height, rgb: data,
      source: { width: oriented.width, height: oriented.height } };
  } catch { throw new CloudClientError('SEGMENT_SOURCE_INVALID', 400); }
}

/** Finds one cut-out in the frame. Never throws for a cut-out it cannot place: that is a `place: null`. */
export async function placeSegment(frame: SegmentFrame, png: Buffer): Promise<Placement> {
  try {
    const meta = await sharp(png, { limitInputPixels: 25_000_000 }).metadata();
    if (!meta.width || !meta.height || meta.width > frame.width || meta.height > frame.height) return { place: null, reason: 'too-large' };
    const { data, info } = await sharp(png, { limitInputPixels: 25_000_000 }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    let opaque = 0;
    for (let p = 3; p < data.length; p += 4) if (data[p]! >= OPAQUE) opaque += 1;
    const areaRatio = Math.round((opaque / (frame.width * frame.height)) * 1e6) / 1e6;
    const found = await locateCrop({ width: frame.width, height: frame.height, data: frame.rgb }, { width: info.width, height: info.height, data });
    return 'place' in found ? { place: found.place, areaRatio } : { place: null, areaRatio, reason: found.reason };
  } catch { return { place: null, reason: 'unreadable' }; }
}
