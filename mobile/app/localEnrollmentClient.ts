import { File } from 'expo-file-system';
import type { EnrollmentAllowanceResponse, EnrollmentIdentityFidelity } from '../../shared/cloud/enrollment';
import type { CloudJobView } from '../../shared/cloud/jobs';
import { toImageUri } from './firstFlow';
import { localJson, downloadLocalPng, quoteInput } from './localCloud';
import { cloudInputJpeg } from './photoEngine';
import type { BodyId } from './faceModel';
import { faceSheetOptions, type Retouch } from './faceSheet';
import type { CloudFaceSheet } from './cloudFaceJournal';

export const fetchAllowance = (token: string) => localJson<EnrollmentAllowanceResponse>('/v1/enrollment/allowance', token);
export const ackLocalSheet = (token: string, id: string) =>
  localJson('/v1/enrollment/sheets/' + encodeURIComponent(id) + '/ack', token, {});
export async function quoteFace(
  token: string,
  shots: string[],
  retouch: Retouch,
  fidelity: EnrollmentIdentityFidelity = 'strict',
  build?: BodyId,
) {
  const images = await Promise.all(shots.map(async (path) => ({ b64: await cloudInputJpeg(path) })));
  return quoteInput(token, {kind: 'image', modelId: 'seedream-5-5', size: 'fal:3:2:1.5K', quality: 'high', format: 'png',
    template: {id: 'imggen2.sheet.face', options: faceSheetOptions(retouch, fidelity, build)}, images});
}
export async function quoteBody(token: string, face: CloudFaceSheet, build: BodyId) {
  const b64 = await new File(toImageUri(face.path)).base64();
  return quoteInput(token, {kind: 'image', modelId: 'seedream-5-5', size: 'fal:16:9:1.5K', quality: 'high', format: 'png',
    template: {id: 'imggen2.sheet.body', options: {build}, sourceSheetId: face.id}, images: [{b64}]});
}
export async function quoteConfirmedStyle(token: string, styleId: string, ratio: string, sheet: {id: string; path: string}) {
  const b64 = await new File(toImageUri(sheet.path)).base64();
  return quoteInput(token, {kind: 'image', modelId: 'seedream-5-5', size: 'fal:' + ratio + ':1.5K', quality: 'high', format: 'png',
    template: {id: 'imggen2.style.withSheet', styleId, sheetId: sheet.id}, images: [{b64}]});
}
export function downloadLocalSheet(token: string, job: CloudJobView) {
  if (!job.resultReady || job.id !== job.sheetId || job.chargedCredits === null ||
    job.settlement !== (job.chargedCredits === 0 ? 'released' : 'committed')) throw new Error('CLOUD_SHEET_SETTLEMENT');
  return downloadLocalPng(token, job.id);
}
