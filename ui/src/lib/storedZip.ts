export interface ZipEntry { name: string; bytes: Uint8Array }
const table = Uint32Array.from({ length: 256 }, (_, value) => {
  let crc = value;
  for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  return crc >>> 0;
});

function checksum(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ table[(crc ^ byte) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

function headers(entry: ZipEntry, offset: number) {
  const name = new TextEncoder().encode(entry.name.replace(/[\\/]/g, "_"));
  const local = new Uint8Array(30 + name.length), directory = new Uint8Array(46 + name.length);
  const a = new DataView(local.buffer), b = new DataView(directory.buffer), crc = checksum(entry.bytes);
  a.setUint32(0, 0x04034b50, true); a.setUint16(4, 20, true); a.setUint16(6, 0x800, true); a.setUint16(12, 33, true);
  a.setUint32(14, crc, true); a.setUint32(18, entry.bytes.length, true); a.setUint32(22, entry.bytes.length, true); a.setUint16(26, name.length, true);
  b.setUint32(0, 0x02014b50, true); b.setUint16(4, 20, true); b.setUint16(6, 20, true); b.setUint16(8, 0x800, true); b.setUint16(14, 33, true);
  b.setUint32(16, crc, true); b.setUint32(20, entry.bytes.length, true); b.setUint32(24, entry.bytes.length, true); b.setUint16(28, name.length, true); b.setUint32(42, offset, true);
  local.set(name, 30); directory.set(name, 46);
  return { local, directory };
}

export function storedZip(entries: readonly ZipEntry[]): Uint8Array {
  if (entries.length > 65535) throw new Error("ZIP_ENTRY_LIMIT");
  const chunks: Uint8Array[] = [], directories: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const { local, directory } = headers(entry, offset);
    chunks.push(local, entry.bytes); directories.push(directory); offset += local.length + entry.bytes.length;
  }
  const directorySize = directories.reduce((sum, item) => sum + item.length, 0), end = new Uint8Array(22), view = new DataView(end.buffer);
  if (offset + directorySize + end.length > 0xffffffff) throw new Error("ZIP_SIZE_LIMIT");
  view.setUint32(0, 0x06054b50, true); view.setUint16(8, entries.length, true); view.setUint16(10, entries.length, true);
  view.setUint32(12, directorySize, true); view.setUint32(16, offset, true);
  const result = new Uint8Array(offset + directorySize + end.length);
  let cursor = 0;
  for (const chunk of [...chunks, ...directories, end]) { result.set(chunk, cursor); cursor += chunk.length; }
  return result;
}
