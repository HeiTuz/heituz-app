import type express from 'express';
import { z } from 'zod';
import { bearer } from './app.js';
import type { CloudAuth } from './auth.js';
import {
  ackSheetDownload,
  deleteEnrollment,
  getEnrollmentAllowance,
  listEnrollmentSheets,
} from './enrollmentStore.js';
import type { CloudStore } from './store.js';

export function mountCloudEnrollment(
  app: express.Express,
  auth: CloudAuth,
  store: CloudStore,
  now: () => number = Date.now,
): void {
  const account = (req: express.Request) => auth.account(bearer(req.headers.authorization));

  app.get('/v1/enrollment/allowance', (req, res) => {
    const accountId = account(req);
    res.json({
      ...getEnrollmentAllowance(store, accountId),
      sheets: listEnrollmentSheets(store, accountId),
    });
  });

  app.post('/v1/enrollment/sheets/:id/ack', (req, res) => {
    const accountId = account(req);
    const sheetId = z.string().min(1).parse(req.params.id);
    res.json(ackSheetDownload(store, accountId, sheetId, now()));
  });

  app.delete('/v1/enrollment', (req, res) => {
    const accountId = account(req);
    res.json(deleteEnrollment(store, accountId));
  });
}
