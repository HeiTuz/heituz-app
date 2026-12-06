import type { CloudJobView } from '../../shared/cloud/jobs';
import type { FaceIntent } from './cloudFaceJournal';
import type { LocalQuote } from './localCloud';

type Port = {
  find: (attempt: string) => Promise<CloudJobView | null>;
  submit: (selection: LocalQuote) => Promise<CloudJobView>;
  get: (id: string) => Promise<CloudJobView>;
};
/** 요청 전 저장된 의도만 복구한다. 응답이 유실되면 같은 시도 ID로 먼저 조회한다. */
export async function resumeFaceJob(intent: FaceIntent, port: Port, accepted: (id: string) => void) {
  const job = intent.jobId ? await port.get(intent.jobId)
    : await port.find(intent.selection.attempt) ?? await port.submit(intent.selection);
  if ((intent.jobId && job.id !== intent.jobId) || job.clientAttemptId !== intent.selection.attempt) throw new Error('서버 작업 번호가 일치하지 않아요.');
  if (!intent.jobId) accepted(job.id);
  return job;
}
