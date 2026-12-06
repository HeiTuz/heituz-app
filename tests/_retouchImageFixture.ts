export function png(width: number, height: number): Uint8Array {
  const b = new Uint8Array(33);
  const v = new DataView(b.buffer);
  v.setUint32(0, 0x89504e47);
  v.setUint32(4, 0x0d0a1a0a);
  v.setUint32(8, 13);
  b.set([0x49, 0x48, 0x44, 0x52], 12);
  v.setUint32(16, width);
  v.setUint32(20, height);
  return b;
}

/** A JPEG: optional EXIF orientation, `pad` bytes of other APP segment data before the frame header. */
export function jpeg(width: number, height: number, opts: { orientation?: number; pad?: number; little?: boolean } = {}): Uint8Array {
  const parts: number[] = [0xff, 0xd8];
  const segment = (marker: number, body: number[]) => parts.push(0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body);
  if (opts.pad) segment(0xe0, new Array(Math.min(opts.pad, 65000)).fill(0));
  if (opts.orientation !== undefined) {
    const le = opts.little ?? false;
    const u16 = (n: number) => (le ? [n & 0xff, n >> 8] : [n >> 8, n & 0xff]);
    const tiff = [...(le ? [0x49, 0x49] : [0x4d, 0x4d]), ...u16(0x2a), ...(le ? [8, 0, 0, 0] : [0, 0, 0, 8]), ...u16(1), ...u16(0x0112), ...u16(3), ...(le ? [1, 0, 0, 0] : [0, 0, 0, 1]), ...u16(opts.orientation), 0, 0, 0, 0, 0, 0];
    segment(0xe1, [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff]);
  }
  segment(0xc0, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  return Uint8Array.from(parts);
}

export function webp(kind: "VP8X" | "VP8L" | "VP8 ", width: number, height: number): Uint8Array {
  const b = new Uint8Array(40);
  const v = new DataView(b.buffer);
  b.set([0x52, 0x49, 0x46, 0x46], 0);
  b.set([0x57, 0x45, 0x42, 0x50], 8);
  b.set([...kind].map((c) => c.charCodeAt(0)), 12);
  if (kind === "VP8X") {
    const w = width - 1;
    const h = height - 1;
    b.set([w & 0xff, (w >> 8) & 0xff, w >> 16, h & 0xff, (h >> 8) & 0xff, h >> 16], 24);
  } else if (kind === "VP8L") {
    b[20] = 0x2f;
    v.setUint32(21, (width - 1) | ((height - 1) << 14), true);
  } else {
    b.set([0x9d, 0x01, 0x2a], 23);
    v.setUint16(26, width, true);
    v.setUint16(28, height, true);
  }
  return b;
}

