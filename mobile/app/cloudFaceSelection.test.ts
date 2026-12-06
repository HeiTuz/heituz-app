import test from 'node:test';
import assert from 'node:assert/strict';
import {
  confirmBodySelection, confirmFaceSelection, confirmedSources, enrollmentRouteKind,
  listFaceProfiles, removeFaceProfile, selectFaceProfile,
} from './cloudFaceSelection';
import type { CloudFaceSheet, FaceJournal } from './cloudFaceJournal';
const face: CloudFaceSheet = {id: 'face', path: 'face.png', beauty: 'natural', makeup: 'remove', cutCount: 3, charge: 0, before: 100, after: 100};
const body = {...face, id: 'body', path: 'body.png', build: 'narrow' as const, sourceFaceId: face.id};
const row: FaceJournal = {styleId: 'style', pending: null, ackId: null, reviewing: true, confirmed: face, candidate: face,
  bodyCandidate: body, bodyConfirmed: body};
test('같은 얼굴을 다시 확정하면 확정 체형과 보관할 PNG 경로를 유지한다', () => {
  const next = {...row, ...confirmFaceSelection(row, {...face})};
  assert.equal(next.bodyConfirmed, body); assert.equal(next.bodyCandidate, body);
  assert.equal(confirmedSources(next).body?.path, 'body.png');
  assert.equal(listFaceProfiles(next).length, 1);
});
test('새 얼굴을 확정하면 이전 얼굴의 체형 후보와 참조를 비우고 새 인물을 추가한다', () => {
  const face2: CloudFaceSheet = {...face, id: 'new-face', path: 'new-face.png'};
  const next = {...row, ...confirmFaceSelection(row, face2)};
  assert.equal(next.bodyConfirmed, null); assert.equal(next.bodyCandidate, null);
  assert.equal(confirmedSources({...next, bodyConfirmed: body}).body, null);
  const profiles = listFaceProfiles(next);
  assert.equal(profiles.length, 2);
  assert.equal(profiles[0].label, '인물 1');
  assert.equal(profiles[0].body?.id, 'body');
  assert.equal(profiles[1].label, '인물 2');
  assert.equal(profiles[1].id, 'new-face');
  assert.equal(next.activeProfileId, 'new-face');
});
test('체형 확정·인물 전환·인물 삭제가 프로필 목록과 활성 시트를 일관되게 갱신한다', () => {
  const face2: CloudFaceSheet = {...face, id: 'face-2', path: 'face-2.png'};
  const body2 = {...face2, id: 'body-2', path: 'body-2.png', build: 'slim' as const, sourceFaceId: 'face-2'};
  const withTwo: FaceJournal = {...row, ...confirmFaceSelection(row, face2)};
  const withBody2: FaceJournal = {...withTwo, ...confirmBodySelection(withTwo, body2)};
  assert.equal(listFaceProfiles(withBody2)[1].body?.id, 'body-2');
  assert.equal(withBody2.bodyConfirmed?.id, 'body-2');

  const switched: FaceJournal = {...withBody2, ...selectFaceProfile(withBody2, face.id)};
  assert.equal(switched.activeProfileId, face.id);
  assert.equal(switched.confirmed?.id, face.id);
  assert.equal(switched.bodyConfirmed?.id, body.id);

  const afterRemoveActive: FaceJournal = {...switched, ...removeFaceProfile(switched, face.id)};
  assert.equal(listFaceProfiles(afterRemoveActive).length, 1);
  assert.equal(afterRemoveActive.activeProfileId, 'face-2');
  assert.equal(afterRemoveActive.confirmed?.id, 'face-2');
  assert.equal(afterRemoveActive.bodyConfirmed?.id, 'body-2');

  const empty: FaceJournal = {...afterRemoveActive, ...removeFaceProfile(afterRemoveActive, 'face-2')};
  assert.equal(listFaceProfiles(empty).length, 0);
  assert.equal(empty.activeProfileId, null);
  assert.equal(empty.confirmed, null);
  assert.equal(empty.bodyConfirmed, null);
});
test('예전 실패 기록의 종류가 불확실하면 얼굴·체형을 고를 복구 화면을 열고 확정 자료를 유지한다', () => {
  assert.equal(enrollmentRouteKind({...row, reviewKind: 'face'}), 'restore');
  assert.equal(confirmedSources(row).body, body);
  assert.equal(enrollmentRouteKind({...row, reviewKind: 'body', reviewKindReliable: true}), 'body');
  assert.equal(enrollmentRouteKind({...row, confirmed: null}), 'face');
});
