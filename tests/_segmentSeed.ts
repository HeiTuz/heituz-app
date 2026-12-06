import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type test from 'node:test';
import sharp from 'sharp';

export interface SeedSegment { index: number; name: string; x: number; y: number; width: number; height: number; alpha?: number; place?: null }
export interface Seed {
  root: string;
  hash: string;
  filename: string;
  source: Buffer;
}

/** A library folder holding one source picture and a hand-written manifest with rectangular cut-outs (no cloud involved). */
export async function seedSegments(t: test.TestContext | null, options: {
  source: Buffer; frame: { width: number; height: number }; sourceSize: { width: number; height: number };
  segments: SeedSegment[]; filename?: string; version?: 1 | 2;
  /** Seed into this library folder (its owner removes it) instead of a temporary one that is removed when `t` ends. */
  root?: string;
}): Promise<Seed> {
  const root = options.root ?? await mkdtemp(join(tmpdir(), 'imggen2-selection-'));
  if (!options.root) t?.after(() => rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const filename = options.filename ?? 'source.png';
  await mkdir(join(root, filename, '..'), { recursive: true });
  await writeFile(join(root, filename), options.source);
  const hash = createHash('sha256').update(options.source).digest('hex'), folder = join(root, 'segments', hash);
  await mkdir(folder, { recursive: true });
  const items = [];
  for (const s of options.segments) {
    const png = await sharp({ create: { width: s.width, height: s.height, channels: 4, background: { r: 200, g: 50, b: 50, alpha: (s.alpha ?? 255) / 255 } } }).png().toBuffer();
    await writeFile(join(folder, `${s.index}.png`), png);
    items.push({ index: s.index, name: s.name, file: `${s.index}.png`, width: s.width, height: s.height,
      ...(options.version === 1 ? {} : { place: s.place === null ? null : { x: s.x, y: s.y, method: 'exact', score: 1 }, areaRatio: 0.1 }) });
  }
  await writeFile(join(folder, 'manifest.json'), JSON.stringify({ sourceHash: hash, createdAt: new Date().toISOString(), segments: items,
    ...(options.version === 1 ? {} : { frame: options.frame, source: options.sourceSize, placementVersion: 1 }) }));
  return { root, hash, filename, source: options.source };
}

export async function flatPng(width: number, height: number, color = '#335577'): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer();
}
