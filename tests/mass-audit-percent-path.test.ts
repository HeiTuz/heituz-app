import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';
import express from 'express';
import { config } from '../config.js';
import { closeDb } from '../lib/db.js';
import * as lifecycle from '../lib/assetLifecycle.ts';

const lifecycleMock = mock.module(new URL('../lib/assetLifecycle.js', import.meta.url).href, { namedExports: lifecycle });
const { registerTrashRoutes } = await import('../routes/trash.ts');
const { registerHistoryRoutes } = await import('../routes/history.ts');
const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'mass-audit-percent-'));
const previous = { generatedDir: config.storage.generatedDir, trashDir: config.storage.trashDir };
config.storage.generatedDir = join(root, 'generated');
config.storage.trashDir = join(root, 'trash');
await mkdir(config.storage.generatedDir);
const app = express();
registerTrashRoutes(app, { rootDir: process.cwd() });
registerHistoryRoutes(app, { rootDir: process.cwd() } as never);
const transport = createServer(app);

after(async () => {
  transport.close();
  lifecycleMock.restore();
  closeDb();
  Object.assign(config.storage, previous);
  await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
});

function request(method: string, url: string): Promise<{ status: number; body: any }> {
  return new Promise((resolve) => {
    const socket = new Socket(), req = new IncomingMessage(socket);
    req.method = method; req.url = url; req.headers = {};
    const res = new ServerResponse(req);
    res.end = (bytes?: unknown) => {
      socket.destroy();
      resolve({ status: res.statusCode, body: bytes ? JSON.parse(String(bytes)) : null });
      return res;
    };
    transport.emit('request', req, res);
  });
}

test('percent filenames retain the selected target across trash and permanent deletion', async () => {
  const selected = 'fixture_1x1_20261103_50%25.png';
  const neighbor = 'fixture_1x1_20261103_50%.png';
  await writeFile(join(config.storage.generatedDir, selected), 'selected');
  await writeFile(join(config.storage.generatedDir, neighbor), 'neighbor');

  const moved = await request('DELETE', `/api/history/${encodeURIComponent(selected)}?to=app`);
  assert.equal(moved.status, 200);
  assert.equal(moved.body.filename, selected);
  assert.equal(existsSync(join(config.storage.generatedDir, selected)), false);
  assert.equal(existsSync(join(config.storage.generatedDir, neighbor)), true);

  const permanent = await request('DELETE', `/api/history/${encodeURIComponent(neighbor)}/permanent`);
  assert.equal(permanent.status, 200);
  assert.equal(existsSync(join(config.storage.generatedDir, neighbor)), false);
});
