import { createReadStream, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Express } from 'express';
import {
  OTA_BUNDLE_FILE_RE,
  OTA_MAX_BUNDLE_BYTES,
  otaManifestSchema,
  otaPlatformSchema,
} from '../shared/cloud/ota.js';
import { CloudError } from './errors.js';

function resolveSafeChild(root: string, ...segments: string[]): string {
  const base = resolve(root);
  const target = resolve(base, ...segments);
  if (target !== base && !target.startsWith(base + '/')) {
    throw new CloudError('OTA_PATH_INVALID', 400);
  }
  return target;
}

export function mountCloudOta(app: Express, otaDir: string): void {
  const root = resolve(otaDir);

  app.get('/v1/ota/:platform/manifest.json', (req, res) => {
    const platform = otaPlatformSchema.safeParse(req.params.platform);
    if (!platform.success) {
      res.status(400).json({ code: 'OTA_PLATFORM_INVALID' });
      return;
    }
    const manifestPath = resolveSafeChild(root, platform.data, 'manifest.json');
    let raw: string;
    try {
      raw = readFileSync(manifestPath, 'utf8');
    } catch {
      res.status(404).json({ code: 'OTA_NOT_PUBLISHED' });
      return;
    }
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      res.status(503).json({ code: 'OTA_MANIFEST_INVALID' });
      return;
    }
    const manifest = otaManifestSchema.safeParse(parsedJson);
    if (!manifest.success || manifest.data.platform !== platform.data) {
      res.status(503).json({ code: 'OTA_MANIFEST_INVALID' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.status(200).json(manifest.data);
  });

  app.get('/v1/ota/:platform/bundles/:file', (req, res) => {
    const platform = otaPlatformSchema.safeParse(req.params.platform);
    const file = typeof req.params.file === 'string' ? req.params.file : '';
    if (!platform.success || !OTA_BUNDLE_FILE_RE.test(file)) {
      res.status(400).json({ code: 'OTA_BUNDLE_INVALID' });
      return;
    }
    const bundlePath = resolveSafeChild(join(root, platform.data, 'bundles'), file);
    let size: number;
    try {
      const stats = statSync(bundlePath);
      if (!stats.isFile() || stats.size <= 0 || stats.size > OTA_MAX_BUNDLE_BYTES) {
        res.status(404).json({ code: 'OTA_BUNDLE_NOT_FOUND' });
        return;
      }
      size = stats.size;
    } catch {
      res.status(404).json({ code: 'OTA_BUNDLE_NOT_FOUND' });
      return;
    }
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', String(size));
    const stream = createReadStream(bundlePath);
    stream.on('error', () => {
      if (!res.headersSent) res.status(500).json({ code: 'OTA_BUNDLE_READ_FAILED' });
      else res.destroy();
    });
    stream.pipe(res);
  });
}
