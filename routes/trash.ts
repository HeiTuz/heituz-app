import type { Express, Request, Response } from 'express';
import { emptyTrash, listTrash, purgeTrashItem, restoreTrashItem, trashPath } from '../lib/appTrash.js';
import { trashAsset } from '../lib/assetLifecycle.js';
import { errInfo } from '../lib/errInfo.js';
import { invalidateHistoryIndex } from '../lib/historyIndex.js';
import type { RuntimeContext } from '../lib/runtimeContext.js';

type TrashParams = { id: string };
const fail = (res: Response, error: unknown) => {
  const err = errInfo(error);
  res.status(err.status || 500).json({ error: err.message, code: err.code });
};

export function registerTrashRoutes(app: Express, ctx: Pick<RuntimeContext, 'rootDir'>): void {
  app.get('/api/trash', async (_req, res) => {
    try { res.json({ items: await listTrash() }); } catch (error) { fail(res, error); }
  });
  // The app's own delete; registered ahead of the history routes, which keep the system trash for everyone else.
  app.delete('/api/history/:filename', async (req: Request<{ filename: string }>, res, next) => {
    if (req.query.to !== 'app') { next(); return; }
    try {
      const result = await trashAsset(ctx.rootDir, req.params.filename, { inApp: true });
      invalidateHistoryIndex();
      res.json(result);
    } catch (error) { fail(res, error); }
  });
  app.get('/api/trash/:id/file', (req: Request<TrashParams>, res) => {
    try { res.sendFile(trashPath(req.params.id), { dotfiles: 'allow' }, (error) => { if (error && !res.headersSent) res.status(404).end(); }); }
    catch (error) { fail(res, error); }
  });
  app.post('/api/trash/:id/restore', async (req: Request<TrashParams>, res) => {
    try {
      const result = await restoreTrashItem(ctx.rootDir, req.params.id);
      invalidateHistoryIndex();
      res.json(result);
    } catch (error) { fail(res, error); }
  });
  app.delete('/api/trash/:id', async (req: Request<TrashParams>, res) => {
    try { res.json(await purgeTrashItem(req.params.id)); } catch (error) { fail(res, error); }
  });
  app.delete('/api/trash', async (_req, res) => {
    try { res.json(await emptyTrash()); } catch (error) { fail(res, error); }
  });
}
