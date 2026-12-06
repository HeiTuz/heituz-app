// 이 전송은 VM 서비스 계정의 기존 SSH 호스트 설정과 Oracle의 비공개 결과 수집 명령을 사용한다.
import { execFile } from 'node:child_process';
import { MAX_IMAGE_BODY_BYTES } from '../boundedBody.js';
import { detectImageMimeFromB64 } from '../refs.js';
import type { FalDownload } from '../fal/types.js';

export type ReadKieGrant = (taskId: string, grant: string, signal: AbortSignal) => Promise<FalDownload>;
const ORIGIN = 'https://tempfile.1f6c22e0a6980b81e6d5c6c5f89b1984.r2.cloudflarestorage.com';
export const MAX_KIE_GRANT_LENGTH = 8192;

export const readOracleKieGrant: ReadKieGrant = async (taskId, grant, signal) => {
  if (grant.length > MAX_KIE_GRANT_LENGTH || !URL.canParse(grant)) throw new Error('Invalid KIE artifact grant');
  const url = new URL(grant);
  if (!/^[0-9a-f]{32}$/.test(taskId) || url.protocol !== 'https:' || url.origin !== ORIGIN || url.username || url.password || url.hash ||
      !url.searchParams.has('X-Amz-Signature')) throw new Error('Invalid KIE artifact grant');
  signal.throwIfAborted();
  const bytes = await new Promise<Buffer>((resolve, reject) => {
    const child = execFile('ssh', ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=8',
      'oracle-free', 'docker', 'exec', '-i', 'heituz-cloud', 'node', '/data/kie-completed/file.mjs'],
    { encoding: 'buffer', timeout: 70_000, maxBuffer: MAX_IMAGE_BODY_BYTES, signal }, (error, stdout) => {
      if (error) reject(new Error('KIE artifact collector did not return a file'));
      else resolve(stdout);
    });
    child.stdin?.on('error', () => { child.kill(); });
    child.stdin?.end(JSON.stringify({ taskId, grant }));
  });
  const contentType = detectImageMimeFromB64(bytes.subarray(0, 64).toString('base64'));
  if (!contentType) throw new Error('KIE collector returned an invalid image');
  return { bytes, contentType };
};
