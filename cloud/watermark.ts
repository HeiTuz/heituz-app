import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import sharp, { type OverlayOptions, type Sharp } from 'sharp';
import { injectXmpLossless, type LosslessXmpFormat } from '../lib/imageXmpInject.js';

export const IPTC_DIGITAL_SOURCE_TYPE_NS = 'http://iptc.org/std/Iptc4xmpExt/2008-02-29/';
export const TRAINED_ALGORITHMIC_MEDIA = 'http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia';
export const XMP_NS = 'http://ns.adobe.com/xap/1.0/';
export const TIFF_NS = 'http://ns.adobe.com/tiff/1.0/';
export const RDF_NS = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
export const HEITUZ_SOFTWARE = 'HeiTuz';

const PNG_SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_XMP_KEYWORD = 'XML:com.adobe.xmp';
const JPEG_XMP_PREFIX = 'http://ns.adobe.com/xap/1.0/\0';
const JPEG_EXIF_PREFIX = 'Exif\0\0';
const DEFAULT_QUALITY = 90;
const svgCache = new Map<string, string>();

export type ImageFormat = LosslessXmpFormat;

export interface WatermarkRuleInput {
  readonly settledWithTrial: boolean;
  readonly activeSubscriber: boolean;
}

export interface ResultPostProcessOptions {
  readonly watermark: boolean;
  readonly markSvgPath?: string | undefined;
  readonly software?: string | undefined;
}

export interface ResultPostProcessOutput {
  readonly bytes: Uint8Array;
  readonly contentType: string;
  readonly sha256: string;
  readonly size: number;
  readonly watermarked: boolean;
  readonly aiMetadataEmbedded: boolean;
}

export interface AiMetadataReadResult {
  readonly format: ImageFormat | null;
  readonly hasXmp: boolean;
  readonly digitalSourceType: string | null;
  readonly software: string | null;
  readonly isAiGenerated: boolean;
}

/** 비구독자가 오늘의 1장(trial) 크레딧을 1크레딧 이상 정산에 쓴 결과에만 워터마크를 넣는다. */
export function shouldApplyWatermark(input: WatermarkRuleInput): boolean {
  return input.settledWithTrial && !input.activeSubscriber;
}

function defaultMarkSvgPath(): string {
  const candidates = [
    fileURLToPath(new URL('../assets/brand/mark.svg', import.meta.url)),
    fileURLToPath(new URL('../../../assets/brand/mark.svg', import.meta.url)),
    resolve(process.cwd(), 'assets/brand/mark.svg'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return candidates[0]!;
}

export function loadMarkSvg(markSvgPath?: string): string {
  const resolved = resolve(markSvgPath ?? defaultMarkSvgPath());
  const cached = svgCache.get(resolved);
  if (cached !== undefined) return cached;
  const svg = readFileSync(resolved, 'utf8');
  svgCache.set(resolved, svg);
  return svg;
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function escapeXmlAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function buildAiMetadataXmp(software = HEITUZ_SOFTWARE): string {
  const escaped = escapeXmlAttr(software);
  return (
    '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>' +
    '<x:xmpmeta xmlns:x="adobe:ns:meta/">' +
    `<rdf:RDF xmlns:rdf="${RDF_NS}">` +
    `<rdf:Description xmlns:Iptc4xmpExt="${IPTC_DIGITAL_SOURCE_TYPE_NS}" ` +
    `xmlns:xmp="${XMP_NS}" xmlns:tiff="${TIFF_NS}" ` +
    `Iptc4xmpExt:DigitalSourceType="${TRAINED_ALGORITHMIC_MEDIA}" ` +
    `xmp:CreatorTool="${escaped}" tiff:Software="${escaped}"/>` +
    '</rdf:RDF></x:xmpmeta><?xpacket end="w"?>'
  );
}

function detectFormatFromMagic(bytes: Uint8Array): { format: ImageFormat; mime: string } | null {
  if (bytes.length >= 8 && PNG_SIGNATURE.every((b, i) => bytes[i] === b)) {
    return { format: 'png', mime: 'image/png' };
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { format: 'jpeg', mime: 'image/jpeg' };
  }
  if (bytes.length >= 12) {
    const head = Buffer.from(bytes.subarray(0, 12)).toString('ascii');
    if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return { format: 'webp', mime: 'image/webp' };
  }
  return null;
}

function passthroughResult(bytes: Uint8Array, contentType: string): ResultPostProcessOutput {
  const copy = Uint8Array.from(bytes);
  return { bytes: copy, contentType, sha256: sha256Hex(copy), size: copy.byteLength, watermarked: false, aiMetadataEmbedded: false };
}

interface DecodedImageInfo {
  readonly width: number;
  readonly height: number;
  readonly hasAlpha: boolean;
}

async function tryDecodeImage(bytes: Uint8Array): Promise<DecodedImageInfo | null> {
  try {
    const meta = await sharp(bytes, { failOn: 'error' }).metadata();
    await sharp(bytes, { failOn: 'error' }).raw().toBuffer({ resolveWithObject: true });
    if (!meta.width || !meta.height) return null;
    return { width: meta.width, height: meta.height, hasAlpha: Boolean(meta.hasAlpha) };
  } catch {
    return null;
  }
}

function recolorMarkSvg(rawSvg: string, color: string, opacity: number, size: number): string {
  const withColor = rawSvg.replace(/currentColor/g, color);
  return withColor.replace(/<svg\b([^>]*)>/i, (_full, attrs: string) => {
    const cleaned = attrs.replace(/\s+(?:width|height|fill|fill-opacity)\s*=\s*(?:"[^"]*"|'[^']*')/gi, '');
    return `<svg${cleaned} width="${size}" height="${size}" fill="${color}" fill-opacity="${opacity}">`;
  });
}

async function buildWatermarkLayers(width: number, height: number, rawSvg: string): Promise<OverlayOptions[]> {
  const shortSide = Math.min(width, height);
  const size = Math.min(shortSide, Math.max(1, Math.round(shortSide * 0.07)));
  const blur = Math.max(1, size * 0.08);
  const offset = Math.max(1, Math.round(size * 0.04));
  const margin = Math.ceil(blur * 2 + offset);
  const x = Math.max(0, width - margin - size);
  const y = Math.max(0, height - margin - size);
  const pad = Math.ceil(blur * 2);
  const fgBuffer = await sharp(Buffer.from(recolorMarkSvg(rawSvg, '#ffffff', 0.72, size))).png().toBuffer();
  const layers: OverlayOptions[] = [];
  const shadowLeft = x + offset - pad;
  const shadowTop = y + offset - pad;
  if (shadowLeft >= 0 && shadowTop >= 0 && shadowLeft + size + pad * 2 <= width && shadowTop + size + pad * 2 <= height) {
    const shadowBuffer = await sharp(Buffer.from(recolorMarkSvg(rawSvg, '#000000', 0.22, size)))
      .extend({ top: pad, bottom: pad, left: pad, right: pad, background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .blur(blur)
      .png()
      .toBuffer();
    layers.push({ input: shadowBuffer, left: shadowLeft, top: shadowTop });
  }
  layers.push({ input: fgBuffer, left: x, top: y });
  return layers;
}

function encodeSharpFormat(pipeline: Sharp, format: ImageFormat, hasAlpha: boolean): Sharp {
  if (format === 'png') return (hasAlpha ? pipeline : pipeline.removeAlpha()).png();
  if (format === 'jpeg') return pipeline.jpeg({ quality: DEFAULT_QUALITY });
  return pipeline.webp({ quality: DEFAULT_QUALITY });
}

async function encodeWithWatermark(
  bytes: Uint8Array,
  info: DecodedImageInfo,
  format: ImageFormat,
  xmp: string,
  software: string,
  markSvgPath?: string,
): Promise<Uint8Array> {
  const markSvg = loadMarkSvg(markSvgPath);
  const oriented = sharp(bytes).rotate();
  const orientedInfo = await oriented.clone().raw().toBuffer({ resolveWithObject: true });
  const layers = await buildWatermarkLayers(orientedInfo.info.width, orientedInfo.info.height, markSvg);
  const pipeline = encodeSharpFormat(oriented.composite(layers), format, info.hasAlpha)
    .withExif({ IFD0: { Software: software } })
    .withXmp(xmp);
  const encoded = await pipeline.toBuffer();
  const finalBuf = format === 'png' ? (injectXmpLossless(encoded, 'png', xmp) ?? encoded) : encoded;
  return new Uint8Array(finalBuf);
}

async function embedMetadataOnly(bytes: Uint8Array, info: DecodedImageInfo, format: ImageFormat, xmp: string, software: string): Promise<Uint8Array> {
  const injected = injectXmpLossless(Buffer.from(bytes), format, xmp);
  if (injected) return new Uint8Array(injected);
  const encoded = await encodeSharpFormat(sharp(bytes), format, info.hasAlpha)
    .withExif({ IFD0: { Software: software } })
    .withXmp(xmp)
    .toBuffer();
  const finalBuf = format === 'png' ? (injectXmpLossless(encoded, 'png', xmp) ?? encoded) : encoded;
  return new Uint8Array(finalBuf);
}

/** 생성 결과 이미지에 워터마크 합성(필요 시)과 AI 생성 출처 메타데이터를 삽입한다. */
export async function applyResultPostProcess(
  bytes: Uint8Array,
  contentType: string,
  options: ResultPostProcessOptions,
): Promise<ResultPostProcessOutput> {
  const detected = detectFormatFromMagic(bytes);
  if (!detected) return passthroughResult(bytes, contentType);
  const decoded = await tryDecodeImage(bytes);
  if (!decoded) return passthroughResult(bytes, detected.mime);
  const software = options.software ?? HEITUZ_SOFTWARE;
  const xmp = buildAiMetadataXmp(software);
  const finalBytes = options.watermark
    ? await encodeWithWatermark(bytes, decoded, detected.format, xmp, software, options.markSvgPath)
    : await embedMetadataOnly(bytes, decoded, detected.format, xmp, software);
  return {
    bytes: finalBytes,
    contentType: detected.mime,
    sha256: sha256Hex(finalBytes),
    size: finalBytes.byteLength,
    watermarked: options.watermark,
    aiMetadataEmbedded: true,
  };
}

type Ns = ReadonlyMap<string, string>;
type XmlFrame = { readonly name: string; readonly scope: Ns; readonly field: 'source' | 'software' | null; text: string };
interface ParsedXmp { digitalSourceType: string | null; software: string | null }

function readXmlAttrs(input: string): Array<[string, string]> | null {
  const attrs: Array<[string, string]> = [];
  let index = 0;
  while (index < input.length) {
    while (index < input.length && /\s/.test(input[index] ?? '')) index += 1;
    if (index >= input.length) return attrs;
    const eq = input.indexOf('=', index);
    const name = eq < 0 ? '' : input.slice(index, eq).trim();
    let quoteAt = eq + 1;
    while (quoteAt < input.length && /\s/.test(input[quoteAt] ?? '')) quoteAt += 1;
    const quote = input[quoteAt];
    const valueEnd = quote === '"' || quote === "'" ? input.indexOf(quote, quoteAt + 1) : -1;
    if (!name || /\s/.test(name) || valueEnd < 0) return null;
    attrs.push([name, input.slice(quoteAt + 1, valueEnd)]);
    index = valueEnd + 1;
  }
  return attrs;
}

function unescapeXml(value: string): string {
  return value.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

function inNs(scope: Ns, qname: string, local: string, ns: string): boolean {
  const colon = qname.indexOf(':');
  if (colon < 0) return qname === local && scope.get('') === ns;
  return qname.slice(colon + 1) === local && scope.get(qname.slice(0, colon)) === ns;
}

function mergeXmlns(scope: Ns, attrs: ReadonlyArray<[string, string]>): Ns {
  const next = new Map(scope);
  for (const [name, value] of attrs) {
    if (name === 'xmlns') next.set('', value);
    else if (name.startsWith('xmlns:')) next.set(name.slice(6), value);
  }
  return next;
}

function applyAttrMetadata(scope: Ns, name: string, raw: string, field: XmlFrame['field'], out: ParsedXmp): void {
  const value = unescapeXml(raw);
  if (name.includes(':') && inNs(scope, name, 'DigitalSourceType', IPTC_DIGITAL_SOURCE_TYPE_NS)) out.digitalSourceType ??= value;
  else if (field === 'source' && name.includes(':') && inNs(scope, name, 'resource', RDF_NS)) out.digitalSourceType ??= value;
  else if (name.includes(':') && (inNs(scope, name, 'Software', TIFF_NS) || inNs(scope, name, 'CreatorTool', XMP_NS))) out.software ??= value;
}

function stepXmpTag(xml: string, lt: number, scope: Ns, stack: XmlFrame[], out: ParsedXmp): { pos: number; scope: Ns } | null {
  const gt = xml.indexOf('>', lt + 1);
  if (gt < 0) return null;
  const closing = xml[lt + 1] === '/';
  const inner = xml.slice(lt + (closing ? 2 : 1), gt).trim();
  const self = !closing && inner.endsWith('/');
  const body = (self ? inner.slice(0, -1) : inner).trim();
  const name = body.split(/\s/, 1)[0] ?? '';
  if (!/^[A-Za-z_][\w.:-]*$/.test(name)) return null;
  if (closing) {
    const top = stack.pop();
    if (!top || top.name !== name) return null;
    const text = unescapeXml(top.text.trim());
    if (top.field === 'source' && text) out.digitalSourceType ??= text;
    if (top.field === 'software' && text) out.software ??= text;
    return { pos: gt + 1, scope: stack.at(-1)?.scope ?? new Map() };
  }
  const attrs = readXmlAttrs(body.slice(name.length));
  if (!attrs) return null;
  const next = mergeXmlns(scope, attrs);
  const field: XmlFrame['field'] = inNs(next, name, 'DigitalSourceType', IPTC_DIGITAL_SOURCE_TYPE_NS) ? 'source'
    : (inNs(next, name, 'Software', TIFF_NS) || inNs(next, name, 'CreatorTool', XMP_NS)) ? 'software' : null;
  for (const [attr, value] of attrs) applyAttrMetadata(next, attr, value, field, out);
  if (!self) stack.push({ name, scope: next, field, text: '' });
  return { pos: gt + 1, scope: self ? scope : next };
}

function parseXmpFields(xml: string): ParsedXmp | null {
  const out: ParsedXmp = { digitalSourceType: null, software: null };
  const stack: XmlFrame[] = [];
  let scope: Ns = new Map(), pos = 0;
  while (pos < xml.length) {
    const lt = xml.indexOf('<', pos);
    if (lt < 0) {
      if (stack.length) stack[stack.length - 1]!.text += xml.slice(pos);
      else if (xml.slice(pos).trim()) return null;
      break;
    }
    if (stack.length) stack[stack.length - 1]!.text += xml.slice(pos, lt);
    else if (xml.slice(pos, lt).trim()) return null;
    if (xml.startsWith('<!--', lt) || xml.startsWith('<?', lt)) {
      const isComment = xml.startsWith('<!--', lt);
      const marker = isComment ? '-->' : '?>';
      const close = xml.indexOf(marker, lt + (isComment ? 4 : 2));
      if (close < 0) return null;
      pos = close + marker.length;
    } else if (xml.startsWith('<![CDATA[', lt)) {
      const close = xml.indexOf(']]>', lt + 9);
      if (close < 0) return null;
      if (stack.length) stack[stack.length - 1]!.text += xml.slice(lt + 9, close);
      pos = close + 3;
    } else {
      const step = stepXmpTag(xml, lt, scope, stack, out);
      if (!step) return null;
      pos = step.pos;
      scope = step.scope;
    }
  }
  return stack.length === 0 ? out : null;
}

function readExifSoftware(tiff: Uint8Array): string | null {
  if (tiff.length < 8) return null;
  const le = tiff[0] === 0x49 && tiff[1] === 0x49;
  const be = tiff[0] === 0x4d && tiff[1] === 0x4d;
  if (!le && !be) return null;
  const buf = Buffer.from(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const u16 = (off: number) => (le ? buf.readUInt16LE(off) : buf.readUInt16BE(off));
  const u32 = (off: number) => (le ? buf.readUInt32LE(off) : buf.readUInt32BE(off));
  if (u16(2) !== 42) return null;
  const ifd0 = u32(4);
  if (ifd0 + 2 > buf.length) return null;
  const count = u16(ifd0);
  for (let i = 0; i < count; i += 1) {
    const off = ifd0 + 2 + i * 12;
    if (off + 12 > buf.length) return null;
    if (u16(off) !== 0x0131 || u16(off + 2) !== 2) continue;
    const len = u32(off + 4);
    const valOff = len <= 4 ? off + 8 : u32(off + 8);
    if (len === 0 || valOff + len > buf.length) return null;
    return buf.subarray(valOff, valOff + len).toString('utf8').replace(/\0+$/, '') || null;
  }
  return null;
}

function tryInflateUtf8(data: Buffer): string | null {
  try { return inflateSync(data).toString('utf8'); }
  catch { return null; }
}

function decodePngTextChunk(type: string, data: Buffer): { keyword: string; text: string } | null {
  const nul = data.indexOf(0x00);
  if (nul < 0) return null;
  const keyword = data.subarray(0, nul).toString('latin1');
  if (type === 'tEXt') return { keyword, text: data.subarray(nul + 1).toString('latin1') };
  if (type === 'zTXt') {
    if (nul + 2 > data.length) return null;
    const text = tryInflateUtf8(data.subarray(nul + 2));
    return text === null ? null : { keyword, text };
  }
  if (type === 'iTXt') {
    if (nul + 3 > data.length) return null;
    const compFlag = data[nul + 1];
    const langEnd = data.indexOf(0x00, nul + 3);
    const transEnd = langEnd < 0 ? -1 : data.indexOf(0x00, langEnd + 1);
    if (transEnd < 0) return null;
    const body = data.subarray(transEnd + 1);
    const text = compFlag === 1 ? tryInflateUtf8(body) : body.toString('utf8');
    return text === null ? null : { keyword, text };
  }
  return null;
}

function inspectPngMetadata(bytes: Uint8Array): { xmp: string | null; software: string | null } {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 8, xmp: string | null = null, software: string | null = null;
  while (pos + 12 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.subarray(pos + 4, pos + 8).toString('latin1');
    const end = pos + 12 + len;
    if (len > 0x7fffffff || end > buf.length) break;
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'iTXt' || type === 'zTXt' || type === 'tEXt') {
      const entry = decodePngTextChunk(type, data);
      if (entry?.keyword === PNG_XMP_KEYWORD) xmp ??= entry.text;
      if (entry?.keyword === 'Software') software ??= entry.text;
    } else if (type === 'eXIf') {
      software ??= readExifSoftware(data);
    }
    pos = end;
    if (type === 'IEND') break;
  }
  return { xmp, software };
}

function inspectJpegMetadata(bytes: Uint8Array): { xmp: string | null; software: string | null } {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 2, xmp: string | null = null, software: string | null = null;
  while (pos + 2 <= buf.length) {
    if (buf[pos] !== 0xff) break;
    const marker = buf[pos + 1]!;
    if (marker === 0xff) { pos += 1; continue; }
    if (marker === 0xda || marker === 0xd9) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { pos += 2; continue; }
    if (pos + 4 > buf.length) break;
    const len = buf.readUInt16BE(pos + 2);
    const end = pos + 2 + len;
    if (len < 2 || end > buf.length) break;
    const payload = buf.subarray(pos + 4, end);
    if (marker === 0xe1) {
      if (payload.subarray(0, JPEG_XMP_PREFIX.length).toString('latin1') === JPEG_XMP_PREFIX) {
        xmp ??= payload.subarray(JPEG_XMP_PREFIX.length).toString('utf8');
      } else if (payload.subarray(0, JPEG_EXIF_PREFIX.length).toString('latin1') === JPEG_EXIF_PREFIX) {
        software ??= readExifSoftware(payload.subarray(JPEG_EXIF_PREFIX.length));
      }
    }
    pos = end;
  }
  return { xmp, software };
}

function inspectWebpMetadata(bytes: Uint8Array): { xmp: string | null; software: string | null } {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 12, xmp: string | null = null, software: string | null = null;
  while (pos + 8 <= buf.length) {
    const fourcc = buf.subarray(pos, pos + 4).toString('latin1');
    const size = buf.readUInt32LE(pos + 4);
    const dataEnd = pos + 8 + size;
    if (size > 0x7fffffff || dataEnd > buf.length) break;
    const data = buf.subarray(pos + 8, dataEnd);
    if (fourcc === 'XMP ') xmp ??= data.toString('utf8');
    if (fourcc === 'EXIF') software ??= readExifSoftware(data);
    pos = dataEnd + (size % 2);
  }
  return { xmp, software };
}

/** 이미지 바이트(PNG/JPEG/WebP)에서 AI 생성 XMP/EXIF 메타데이터를 순수 파싱으로 읽는다. */
export function readAiMetadata(bytes: Uint8Array, _contentType?: string): AiMetadataReadResult {
  const detected = detectFormatFromMagic(bytes);
  if (!detected) return { format: null, hasXmp: false, digitalSourceType: null, software: null, isAiGenerated: false };
  const raw = detected.format === 'png' ? inspectPngMetadata(bytes)
    : detected.format === 'jpeg' ? inspectJpegMetadata(bytes) : inspectWebpMetadata(bytes);
  const parsed = raw.xmp ? parseXmpFields(raw.xmp) : null;
  const digitalSourceType = parsed?.digitalSourceType ?? null;
  const software = raw.software ?? parsed?.software ?? null;
  return {
    format: detected.format,
    hasXmp: Boolean(raw.xmp),
    digitalSourceType,
    software,
    isAiGenerated: digitalSourceType === TRAINED_ALGORITHMIC_MEDIA,
  };
}
