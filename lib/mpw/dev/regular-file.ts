import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import type { BigIntStats } from "node:fs";
export const IMAGE_MAX_BYTES = 20 * 1024 * 1024;

function sameIdentity(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}
function sameContents(a: BigIntStats, b: BigIntStats): boolean {
  return sameIdentity(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}
// O_NONBLOCK also prevents a regular-file-to-FIFO race from blocking the process.
// Read from a checked descriptor, never allocate according to an unchecked size.
export async function readRegularFile(path: string, maxBytes = IMAGE_MAX_BYTES): Promise<Buffer> {
  if (typeof path !== 'string' || !path || path.includes('\0') || !Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error('파일 경로와 크기 제한을 확인하세요.');
  const initial = await lstat(path, { bigint: true });
  if (!initial.isFile() || initial.isSymbolicLink()) throw new Error('일반 파일만 읽을 수 있습니다. 심볼릭 링크는 허용되지 않습니다.');
  if (initial.size > BigInt(maxBytes)) throw new Error(`파일 크기는 ${maxBytes}바이트 이하여야 합니다.`);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || !sameContents(initial, before)) throw new Error('파일을 여는 동안 파일이 변경됐습니다.');
    if (before.size > BigInt(maxBytes)) throw new Error(`파일 크기는 ${maxBytes}바이트 이하여야 합니다.`);
    const bytes = Buffer.alloc(Number(before.size) + 1);
    let length = 0;
    while (length < bytes.length) {
      const result = await file.read(bytes, length, bytes.length - length, length);
      if (!result.bytesRead) break;
      length += result.bytesRead;
    }
    const after = await file.stat({ bigint: true });
    const pathname = await lstat(path, { bigint: true });
    if (length !== Number(before.size) || !pathname.isFile() || pathname.isSymbolicLink() || !sameContents(before, after) || !sameContents(after, pathname)) throw new Error('파일을 읽는 동안 파일이 변경됐습니다.');
    return bytes.subarray(0, length);
  } finally { await file.close(); }
}
