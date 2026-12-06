import { useEffect, useRef, useState } from 'react';
import type { EnrollmentAllowanceResponse } from '../../shared/cloud/enrollment';
import { readJournal, retainDownloadedSheet, writeJournal, type FaceIntent, type FaceJournal } from './cloudFaceJournal';
import { resumeFaceJob } from './cloudFaceRecovery';
import { ackLocalSheet, downloadLocalSheet, fetchAllowance } from './localEnrollmentClient';
import { findLocalAttempt, getLocalJob, isRemoteCloud, readLocalBalance, submitLocal, type loginLocal } from './localCloud';
import { pendingDeletion } from './localDeletion';
import { File } from 'expo-file-system';
import { toImageUri } from './firstFlow';
import { beginEnrollment } from './cloudFaceSelection';

export type LocalSession = Awaited<ReturnType<typeof loginLocal>>;
type SessionProps = { session: LocalSession; styleId: string; onBalance: (value: number) => void; onSessionExpired?: () => void };

async function collectFace(intent: FaceIntent, session: LocalSession, active: () => boolean,
  save: (patch: Partial<FaceJournal>) => void, onBalance: (value: number) => void) {
  const { token, accountId } = session;
  const port = { find: (a: string) => findLocalAttempt(token, a), submit: (q: FaceIntent['selection']) => submitLocal(token, q),
    get: (id: string) => getLocalJob(token, id) };
  let job = await resumeFaceJob(intent, port, (id) => save({ pending: { ...intent, jobId: id } }));
  const deadline = Date.now() + (isRemoteCloud ? 180_000 : 90_000);
  const pollInterval = isRemoteCloud ? 1_000 : 500;
  while (!job.resultReady) {
    if (job.state === 'failed' || job.state === 'canceled') {
      save({ pending: null }); throw new Error(job.code ?? 'CLOUD_ENROLL_ENDED');
    }
    if (!active() || Date.now() >= deadline) throw new Error('CLOUD_ENROLL_RECHECK');
    await new Promise<void>((resolve) => setTimeout(resolve, pollInterval));
    job = await port.get(job.id);
  }
  if (!job.sheetId || job.chargedCredits === null) throw new Error('CLOUD_ENROLL_SETTLEMENT');
  const after = await readLocalBalance(token);
  const downloaded = await downloadLocalSheet(token, job);
  if (!active() || pendingDeletion()) { new File(toImageUri(downloaded)).delete(); return; }
  const path = retainDownloadedSheet(accountId, job.sheetId, downloaded);
  const sheet = { id: job.sheetId, path, charge: job.chargedCredits, before: intent.selection.before, after,
    beauty: intent.beauty, makeup: intent.makeup, ...(intent.fidelity ? { fidelity: intent.fidelity } : {}),
    ...(intent.build ? { build: intent.build } : {}), cutCount: intent.cutCount };
  save({ reviewKind: intent.kind ?? 'face', reviewKindReliable: true, ...(intent.kind === 'body' ? { bodyCandidate: {...sheet, build: intent.build, sourceFaceId: intent.sourceFaceId} }
    : {candidate: sheet}), pending: null, ackId: job.sheetId, reviewing: true });
  onBalance(after);
}

function useResumeOnMount(alive: { current: boolean }, execute: () => Promise<void>) {
  const initial = useRef(execute);
  useEffect(() => {
    alive.current = true;
    void initial.current();
    return () => { alive.current = false; };
  }, []);
}

const TERMINAL_JOB_ERRORS = new Set([
  'CREDIT_QUOTE_CHANGED', 'CREDIT_QUOTE_INVALID', 'CREDIT_INSUFFICIENT_BALANCE',
  'ENROLLMENT_SHEET_LIMIT_EXCEEDED', 'CLOUD_RESULT_NOT_FOUND', 'CLOUD_INPUT_INVALID', 'CLOUD_TEMPLATE_OPTION_INVALID',
]);

function handleFaceJobError(
  cause: unknown,
  save: (patch: Partial<FaceJournal>) => void,
  setError: (value: string) => void,
  onSessionExpired?: () => void,
) {
  const message = cause instanceof Error ? cause.message : 'CLOUD_CHECK_CONNECTION';
  if (message === 'CLOUD_SESSION_REQUIRED' && onSessionExpired) { onSessionExpired(); return; }
  if (TERMINAL_JOB_ERRORS.has(message)) save({ pending: null });
  setError(message === 'CLOUD_RESULT_NOT_FOUND' ? 'CLOUD_SHEET_EXPIRED' : message);
}

export function useCloudFaceJob({ session, styleId, onBalance, onSessionExpired }: SessionProps) {
  const { accountId, token } = session;
  const [row, setRow] = useState(() => readJournal(accountId));
  const latest = useRef(row);
  const [support, setSupport] = useState<EnrollmentAllowanceResponse | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const alive = useRef(true);
  const sessionExpiredRef = useRef(onSessionExpired);
  sessionExpiredRef.current = onSessionExpired;
  const save = (patch: Partial<FaceJournal>) => {
    if (!alive.current || pendingDeletion()) throw new Error('CLOUD_FACE_CLOSED');
    const next = { ...latest.current, ...patch };
    writeJournal(accountId, next);
    latest.current = next; setRow(next);
  };
  async function refresh() {
    const value = await fetchAllowance(token);
    if (alive.current) setSupport(value);
    return value;
  }
  async function acknowledge() {
    const id = latest.current.ackId;
    if (id) { await ackLocalSheet(token, id); save({ ackId: null }); }
  }
  async function execute(intent?: FaceIntent) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try {
      await acknowledge();
      if (intent && !latest.current.pending) save(beginEnrollment(intent, styleId));
      const pending = latest.current.pending;
      if (pending) {
        if (!latest.current.reviewKindReliable) save(beginEnrollment(pending, latest.current.styleId));
        await collectFace(pending, session, () => alive.current, save, onBalance);
        await acknowledge();
      }
      await refresh();
    } catch (cause) {
      if (alive.current) handleFaceJobError(cause, save, setError, sessionExpiredRef.current);
    } finally { lock.current = false; if (alive.current) setBusy(false); }
  }
  useResumeOnMount(alive, execute);
  return { row, support, busy, error, refresh, execute, save };
}
