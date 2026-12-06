import assert from "node:assert/strict";
import { test } from "node:test";
import { addGenerationMetadata, hasGenerationMetadata } from "./generationMetadata.ts";

const SOURCE = "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia";
const NAMESPACE = "http://iptc.org/std/Iptc4xmpExt/2008-02-29/";

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: number[]): Uint8Array {
  const body = [type.charCodeAt(0), type.charCodeAt(1), type.charCodeAt(2), type.charCodeAt(3), ...data];
  const crc = crc32(Uint8Array.from(body));
  const length = data.length;
  return Uint8Array.from([
    (length >>> 24) & 255, (length >>> 16) & 255, (length >>> 8) & 255, length & 255,
    ...body, (crc >>> 24) & 255, (crc >>> 16) & 255, (crc >>> 8) & 255, crc & 255,
  ]);
}

function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}

function contains(haystack: Uint8Array, needle: Uint8Array): boolean {
  for (let index = 0; index <= haystack.length - needle.length; index += 1) {
    if (needle.every((byte, offset) => haystack[index + offset] === byte)) return true;
  }
  return false;
}

function adler(data: number[]): number {
  let a = 1;
  let b = 0;
  for (const byte of data) { a = (a + byte) % 65521; b = (b + a) % 65521; }
  return ((b << 16) | a) >>> 0;
}

function samplePng(): Uint8Array {
  const pixels = [0, 255, 0, 0];
  const sum = adler(pixels);
  const idat = [0x78, 0x01, 0x01, 0x04, 0x00, 0xfb, 0xff, ...pixels,
    (sum >>> 24) & 255, (sum >>> 16) & 255, (sum >>> 8) & 255, sum & 255];
  return join([
    Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]),
    chunk("gAMA", [0, 0, 0xb1, 0x8f]),
    chunk("IDAT", idat),
    chunk("IEND", []),
  ]);
}

function sampleJpeg(): Uint8Array {
  return Uint8Array.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x12, 0x34, 0xff, 0xd9,
  ]);
}

function pngItxt(bytes: Uint8Array): Uint8Array[] {
  const found: Uint8Array[] = [];
  let pos = 8;
  while (pos + 12 <= bytes.length) {
    const length = ((bytes[pos]! << 24) | (bytes[pos + 1]! << 16) | (bytes[pos + 2]! << 8) | bytes[pos + 3]!) >>> 0;
    const type = String.fromCharCode(bytes[pos + 4]!, bytes[pos + 5]!, bytes[pos + 6]!, bytes[pos + 7]!);
    const body = bytes.subarray(pos + 4, pos + 8 + length);
    const stored = ((bytes[pos + 8 + length]! << 24) | (bytes[pos + 9 + length]! << 16) | (bytes[pos + 10 + length]! << 8) | bytes[pos + 11 + length]!) >>> 0;
    assert.equal(stored, crc32(body), type);
    if (type === "iTXt") found.push(bytes.subarray(pos + 8, pos + 8 + length));
    pos += 12 + length;
    if (type === "IEND") break;
  }
  return found;
}

test("PNG iTXt에 표준 출처 URI와 맞는 CRC를 넣고 픽셀과 색 정보를 유지한다", () => {
  const plain = samplePng();
  assert.equal(hasGenerationMetadata(plain, "png"), false);
  const once = addGenerationMetadata(plain, "png");
  const texts = pngItxt(once);
  assert.equal(texts.length, 1);
  const text = new TextDecoder().decode(texts[0]);
  assert.ok(text.includes('<?xpacket begin="\uFEFF"'));
  assert.equal(text.includes(SOURCE), true);
  assert.equal(text.includes(NAMESPACE), true);
  assert.equal(text.startsWith("XML:com.adobe.xmp\0\0\0\0\0"), true);
  const gama = chunk("gAMA", [0, 0, 0xb1, 0x8f]);
  const idatType = plain.indexOf(0x49);
  const idatLength = (plain[idatType - 4]! << 24) | plain[idatType - 1]!;
  const idat = plain.subarray(idatType - 4, idatType + 8 + idatLength);
  assert.equal(contains(once, gama), true);
  assert.equal(contains(once, idat), true);
  const twice = addGenerationMetadata(once, "png");
  assert.equal(pngItxt(twice).length, 1);
  assert.equal(hasGenerationMetadata(twice, "png"), true);
});

test("IDAT 안의 출처 문자열은 생성 메타데이터가 아니다", () => {
  const noise = chunk("IDAT", [...new TextEncoder().encode(SOURCE)]);
  const png = join([
    Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]),
    noise,
    chunk("IEND", []),
  ]);
  assert.equal(hasGenerationMetadata(png, "png"), false);
});

test("JPEG APP1 XMP만 출처로 보고 스캔 데이터는 유지하며 두 번 넣지 않는다", () => {
  const plain = sampleJpeg();
  assert.equal(hasGenerationMetadata(plain, "jpeg"), false);
  const once = addGenerationMetadata(plain, "jpeg");
  const scan = Uint8Array.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x12, 0x34, 0xff, 0xd9]);
  assert.equal(contains(once, scan), true);
  assert.equal(contains(once, plain.subarray(2, 20)), true);
  const payload = new TextDecoder().decode(once);
  assert.equal(payload.includes("http://ns.adobe.com/xap/1.0/"), true);
  assert.equal(payload.includes(SOURCE), true);
  const twice = addGenerationMetadata(once, "jpeg");
  assert.equal(twice.length, once.length);
  assert.equal(hasGenerationMetadata(plain, "png"), false);
});

function xmp(inner: string): string {
  return "<?xpacket begin=\"\uFEFF\" id=\"W5M0MpCehiHzreSzNTczkc9d\"?>" +
    "<x:xmpmeta xmlns:x=\"adobe:ns:meta/\"><rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\">" +
    inner + "</rdf:RDF></x:xmpmeta><?xpacket end=\"w\"?>";
}

function pngWithXmp(xml: string): Uint8Array {
  const plain = samplePng();
  const data = [
    ..."XML:com.adobe.xmp".split("").map((char) => char.charCodeAt(0)),
    0, 0, 0, 0, 0, ...new TextEncoder().encode(xml),
  ];
  const idat = plain.indexOf(0x49);
  return join([plain.subarray(0, idat - 4), chunk("iTXt", data), plain.subarray(idat - 4)]);
}

function jpegWithXmp(xml: string): Uint8Array {
  const payload = [
    ..."http://ns.adobe.com/xap/1.0/\0".split("").map((char) => char.charCodeAt(0)),
    ...new TextEncoder().encode(xml),
  ];
  const length = payload.length + 2;
  const plain = sampleJpeg();
  return join([plain.subarray(0, 2), Uint8Array.from([0xff, 0xe1, length >> 8, length & 255, ...payload]), plain.subarray(2)]);
}

test("설명, 주석, 다른 속성과 깨진 XML은 생성 출처가 아니다", () => {
  const note = xmp("<rdf:Description xmlns:dc=\"http://purl.org/dc/elements/1.1/\"><!-- " + SOURCE + " --><dc:description>" + SOURCE + "</dc:description></rdf:Description>");
  const credit = xmp("<rdf:Description xmlns:photoshop=\"http://ns.adobe.com/photoshop/1.0/\" photoshop:Credit=\"" + SOURCE + "\"/>");
  const broken = xmp("<rdf:Description xmlns:Iptc4xmpExt=\"" + NAMESPACE + "\" Iptc4xmpExt:DigitalSourceType=\"" + SOURCE + "\">");
  assert.equal(hasGenerationMetadata(pngWithXmp(note), "png"), false);
  assert.equal(hasGenerationMetadata(jpegWithXmp(credit), "jpeg"), false);
  assert.equal(hasGenerationMetadata(pngWithXmp(broken), "png"), false);
});

test("IPTC 네임스페이스의 DigitalSourceType 값만 생성 출처다", () => {
  const element = xmp("<Iptc4xmpExt:DigitalSourceType xmlns:Iptc4xmpExt=\"" + NAMESPACE + "\">" + SOURCE + "</Iptc4xmpExt:DigitalSourceType>");
  const resource = xmp("<Iptc4xmpExt:DigitalSourceType xmlns:Iptc4xmpExt=\"" + NAMESPACE + "\" xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\" rdf:resource=\"" + SOURCE + "\"/>");
  const alias = xmp("<rdf:Description xmlns:ns0=\"" + NAMESPACE + "\" ns0:DigitalSourceType=\"" + SOURCE + "\"/>");
  const wrong = xmp("<rdf:Description xmlns:Iptc4xmpExt=\"http://example.invalid/\" Iptc4xmpExt:DigitalSourceType=\"" + SOURCE + "\"/>");
  assert.equal(hasGenerationMetadata(pngWithXmp(element), "png"), true);
  assert.equal(hasGenerationMetadata(jpegWithXmp(resource), "jpeg"), true);
  assert.equal(hasGenerationMetadata(pngWithXmp(alias), "png"), true);
  assert.equal(hasGenerationMetadata(jpegWithXmp(wrong), "jpeg"), false);
});
