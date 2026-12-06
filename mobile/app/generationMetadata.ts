/** 앱이 새로 저장하는 생성 파일에만 호출한다. 기기 사진은 기존 생성 출처가 확인된 경우에만 보정본으로 이어 준다. */

const SOURCE = "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia";
const NAMESPACE = "http://iptc.org/std/Iptc4xmpExt/2008-02-29/";
const PNG_KEYWORD = "XML:com.adobe.xmp";
const JPEG_NAMESPACE = "http://ns.adobe.com/xap/1.0/\0";
const PNG_SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

type Format = "png" | "jpeg";

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function ascii(text: string): Uint8Array {
  return Uint8Array.from(text, (char) => char.charCodeAt(0));
}

function textOf(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

function packet(): Uint8Array {
  return new TextEncoder().encode(
    "<?xpacket begin=\"\uFEFF\" id=\"W5M0MpCehiHzreSzNTczkc9d\"?>" +
    "<x:xmpmeta xmlns:x=\"adobe:ns:meta/\"><rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\">" +
    "<rdf:Description xmlns:Iptc4xmpExt=\"" + NAMESPACE + "\" Iptc4xmpExt:DigitalSourceType=\"" + SOURCE + "\"/>" +
    "</rdf:RDF></x:xmpmeta><?xpacket end=\"w\"?>",
  );
}

function u32(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset]! << 24) | (bytes[offset + 1]! << 16) | (bytes[offset + 2]! << 8) | bytes[offset + 3]!) >>> 0;
}

function same(left: Uint8Array, right: Uint8Array): boolean {
  return right.length <= left.length && right.every((byte, index) => left[index] === byte);
}

type PngChunk = { type: string; data: Uint8Array; raw: Uint8Array };

function pngChunks(bytes: Uint8Array): PngChunk[] | null {
  if (!same(bytes, PNG_SIGNATURE)) return null;
  const chunks: PngChunk[] = [];
  let pos = 8;
  while (pos + 8 <= bytes.length) {
    const length = u32(bytes, pos);
    const type = textOf(bytes.subarray(pos + 4, pos + 8));
    const end = pos + 12 + length;
    if (length > 0x7fffffff || end > bytes.length) return null;
    chunks.push({ type, data: bytes.subarray(pos + 8, pos + 8 + length), raw: bytes.subarray(pos, end) });
    pos = end;
    if (type === "IEND") return pos === bytes.length ? chunks : null;
  }
  return null;
}

type Ns = ReadonlyMap<string, string>;
type Attrs = ReadonlyArray<readonly [string, string]>;
type Frame = { name: string; scope: Ns; source: boolean; text: string };
const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";

function readAttrs(input: string): Attrs | null {
  const attrs: Array<[string, string]> = [];
  let index = 0;
  while (index < input.length) {
    while (index < input.length && /\s/.test(input[index] ?? "")) index += 1;
    if (index >= input.length) return attrs;
    const eq = input.indexOf("=", index);
    const name = eq < 0 ? "" : input.slice(index, eq).trim();
    let quoteAt = eq + 1;
    while (quoteAt < input.length && /\s/.test(input[quoteAt] ?? "")) quoteAt += 1;
    const quote = input[quoteAt];
    const valueEnd = quote === '"' || quote === "'" ? input.indexOf(quote, quoteAt + 1) : -1;
    if (!name || /\s/.test(name) || valueEnd < 0) return null;
    attrs.push([name, input.slice(quoteAt + 1, valueEnd)]);
    index = valueEnd + 1;
  }
  return attrs;
}

function withXmlns(scope: Ns, attrs: Attrs): Ns {
  const next = new Map(scope);
  for (const [name, value] of attrs) {
    if (name === "xmlns") next.set("", value);
    else if (name.startsWith("xmlns:")) next.set(name.slice(6), value);
  }
  return next;
}

function inNamespace(scope: Ns, name: string, local: string, namespace: string): boolean {
  const colon = name.indexOf(":");
  if (colon < 0) return name === local && scope.get("") === namespace;
  return name.slice(colon + 1) === local && scope.get(name.slice(0, colon)) === namespace;
}

function isSourceAttr(scope: Ns, name: string, value: string): boolean {
  return name.includes(":") && value === SOURCE && inNamespace(scope, name, "DigitalSourceType", NAMESPACE);
}

function isResource(scope: Ns, name: string, value: string): boolean {
  return name.includes(":") && value === SOURCE && inNamespace(scope, name, "resource", RDF);
}

function hasDigitalSource(xml: string): boolean {
  const stack: Frame[] = [];
  let scope: Ns = new Map();
  let pos = 0;
  let found = false;
  while (pos < xml.length) {
    const step = nextXml(xml, pos, scope, stack);
    if (!step) return false;
    found = found || step.found;
    scope = step.scope;
    pos = step.pos;
  }
  return stack.length === 0 && found;
}

function nextXml(xml: string, pos: number, scope: Ns, stack: Frame[]) {
  const lt = xml.indexOf("<", pos);
  if (lt < 0) {
    if (stack.length) stack[stack.length - 1]!.text += xml.slice(pos);
    else if (xml.slice(pos).trim()) return null;
    return { pos: xml.length, scope, found: false };
  }
  if (stack.length) stack[stack.length - 1]!.text += xml.slice(pos, lt);
  else if (xml.slice(pos, lt).trim()) return null;
  if (xml.startsWith("<!--", lt)) return closeMarker(xml, lt + 4, "-->", scope);
  if (xml.startsWith("<?", lt)) return closeMarker(xml, lt + 2, "?>", scope);
  if (xml.startsWith("<![CDATA[", lt)) return cdata(xml, lt, stack, scope);
  return tagAt(xml, lt, scope, stack);
}

function closeMarker(xml: string, from: number, marker: string, scope: Ns) {
  const close = xml.indexOf(marker, from);
  return close < 0 ? null : { pos: close + marker.length, scope, found: false };
}

function cdata(xml: string, lt: number, stack: Frame[], scope: Ns) {
  const close = xml.indexOf("]]>", lt + 9);
  if (close < 0) return null;
  if (stack.length) stack[stack.length - 1]!.text += xml.slice(lt + 9, close);
  return { pos: close + 3, scope, found: false };
}

function tagAt(xml: string, lt: number, scope: Ns, stack: Frame[]) {
  const gt = xml.indexOf(">", lt + 1);
  if (gt < 0) return null;
  const closing = xml[lt + 1] === "/";
  const inner = xml.slice(lt + (closing ? 2 : 1), gt).trim();
  const self = !closing && inner.endsWith("/");
  const body = (self ? inner.slice(0, -1) : inner).trim();
  const name = body.split(/\s/, 1)[0] ?? "";
  if (!/^[A-Za-z_][\w.:-]*$/.test(name)) return null;
  if (closing) return endTag(name, gt, stack);
  const attrs = readAttrs(body.slice(name.length));
  if (!attrs) return null;
  const next = withXmlns(scope, attrs);
  const source = inNamespace(next, name, "DigitalSourceType", NAMESPACE);
  const found = attrs.some(([attr, value]) => isSourceAttr(next, attr, value) || (source && isResource(next, attr, value)));
  if (!self) stack.push({ name, scope: next, source, text: "" });
  return { pos: gt + 1, scope: self ? scope : next, found };
}

function endTag(name: string, gt: number, stack: Frame[]) {
  const top = stack.pop();
  if (!top || top.name !== name) return null;
  return { pos: gt + 1, scope: stack.at(-1)?.scope ?? new Map(), found: top.source && top.text.trim() === SOURCE };
}

function pngXmpText(data: Uint8Array): string | null {
  const keywordEnd = data.indexOf(0);
  if (keywordEnd < 0 || textOf(data.subarray(0, keywordEnd)) !== PNG_KEYWORD) return null;
  return textOf(data.subarray(keywordEnd + 5));
}

function pngHas(bytes: Uint8Array): boolean {
  const chunks = pngChunks(bytes);
  return Boolean(chunks?.some((chunk) => chunk.type === "iTXt" && hasDigitalSource(pngXmpText(chunk.data) ?? "")));
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const body = concat([ascii(type), data]);
  const out = new Uint8Array(8 + body.length);
  const length = data.length;
  out.set([(length >>> 24) & 255, (length >>> 16) & 255, (length >>> 8) & 255, length & 255]);
  out.set(body, 4);
  const crc = crc32(body);
  out.set([(crc >>> 24) & 255, (crc >>> 16) & 255, (crc >>> 8) & 255, crc & 255], 4 + body.length);
  return out;
}

function addPng(bytes: Uint8Array): Uint8Array {
  const chunks = pngChunks(bytes);
  const idat = chunks?.findIndex((chunk) => chunk.type === "IDAT") ?? -1;
  if (!chunks || idat < 0 || pngHas(bytes)) return bytes;
  const data = concat([ascii(PNG_KEYWORD), Uint8Array.from([0, 0, 0, 0, 0]), packet()]);
  const parts: Uint8Array[] = [PNG_SIGNATURE];
  chunks.forEach((chunk, index) => {
    if (index === idat) parts.push(pngChunk("iTXt", data));
    parts.push(chunk.raw);
  });
  return concat(parts);
}

type JpegSegment = { marker: number; bytes: Uint8Array; payload: Uint8Array };

function jpegParts(bytes: Uint8Array): { segments: JpegSegment[]; scan: number } | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const segments: JpegSegment[] = [];
  let pos = 2;
  while (pos + 1 < bytes.length) {
    if (bytes[pos] !== 0xff) return null;
    const marker = bytes[pos + 1]!;
    if (marker === 0xff) {
      pos += 1;
      continue;
    }
    if (marker === 0xda) return { segments, scan: pos };
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      segments.push({ marker, bytes: bytes.subarray(pos, pos + 2), payload: new Uint8Array() });
      pos += 2;
      continue;
    }
    if (pos + 3 >= bytes.length) return null;
    const length = (bytes[pos + 2]! << 8) | bytes[pos + 3]!;
    const end = pos + 2 + length;
    if (length < 2 || end > bytes.length) return null;
    segments.push({ marker, bytes: bytes.subarray(pos, end), payload: bytes.subarray(pos + 4, end) });
    pos = end;
  }
  return null;
}

function jpegHas(bytes: Uint8Array): boolean {
  const parsed = jpegParts(bytes);
  if (!parsed) return false;
  return parsed.segments.some((segment) => {
    return segment.marker === 0xe1 && same(segment.payload, ascii(JPEG_NAMESPACE)) && hasDigitalSource(textOf(segment.payload.subarray(ascii(JPEG_NAMESPACE).length)));
  });
}

function addJpeg(bytes: Uint8Array): Uint8Array {
  const parsed = jpegParts(bytes);
  if (!parsed || jpegHas(bytes)) return bytes;
  const payload = concat([ascii(JPEG_NAMESPACE), packet()]);
  if (payload.length > 65533) return bytes;
  const segment = new Uint8Array(4 + payload.length);
  segment.set([0xff, 0xe1, (payload.length + 2) >> 8, (payload.length + 2) & 255]);
  segment.set(payload, 4);
  let insert = 0;
  for (const item of parsed.segments) {
    const exif = item.marker === 0xe1 && textOf(item.payload).startsWith("Exif");
    if (item.marker === 0xe0 || exif || item.marker === 0xe2) insert += 1;
    else break;
  }
  const kept = parsed.segments.map((item) => item.bytes);
  return concat([bytes.subarray(0, 2), ...kept.slice(0, insert), segment, ...kept.slice(insert), bytes.subarray(parsed.scan)]);
}

export function hasGenerationMetadata(bytes: Uint8Array, format: Format): boolean {
  return format === "png" ? pngHas(bytes) : jpegHas(bytes);
}

export function addGenerationMetadata(bytes: Uint8Array, format: Format): Uint8Array {
  return format === "png" ? addPng(bytes) : addJpeg(bytes);
}
