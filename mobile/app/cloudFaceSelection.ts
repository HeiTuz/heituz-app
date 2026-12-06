import type { CloudBodySheet, CloudFaceSheet, FaceIntent, FaceJournal, FaceProfile } from './cloudFaceJournal';

export function beginEnrollment(intent: FaceIntent, styleId: string) {
  return {pending: intent, styleId, reviewKind: intent.kind ?? 'face', reviewKindReliable: true, reviewing: true};
}
export function enrollmentReviewKind(row: Pick<FaceJournal, 'pending' | 'reviewKind'>) {
  return row.pending ? row.pending.kind ?? 'face' : row.reviewKind ?? 'face';
}
export function enrollmentRouteKind(row: FaceJournal) {
  return row.reviewing && !row.pending && row.confirmed && !row.reviewKindReliable ? 'restore' : enrollmentReviewKind(row);
}

export function confirmedSources(row: FaceJournal) {
  return {face: row.confirmed, body: row.bodyConfirmed?.sourceFaceId === row.confirmed?.id ? row.bodyConfirmed : null};
}

export function listFaceProfiles(row: FaceJournal): FaceProfile[] {
  if (row.profiles && row.profiles.length > 0) return row.profiles;
  const sources = confirmedSources(row);
  if (!sources.face) return [];
  return [{ id: sources.face.id, label: '인물 1', face: sources.face, body: sources.body, createdAt: 0 }];
}

export function selectFaceProfile(row: FaceJournal, profileId: string): Partial<FaceJournal> {
  const profiles = listFaceProfiles(row);
  const profile = profiles.find(p => p.id === profileId);
  if (!profile) return {};
  return {
    profiles,
    activeProfileId: profile.id,
    confirmed: profile.face,
    bodyConfirmed: profile.body,
  };
}

export function removeFaceProfile(row: FaceJournal, profileId: string): Partial<FaceJournal> {
  const nextProfiles = listFaceProfiles(row).filter(p => p.id !== profileId);
  const currentActive = row.activeProfileId ?? row.confirmed?.id ?? null;
  const nextActive = (currentActive && currentActive !== profileId
    ? nextProfiles.find(p => p.id === currentActive)
    : undefined) ?? nextProfiles[0] ?? null;
  return {
    profiles: nextProfiles,
    activeProfileId: nextActive?.id ?? null,
    confirmed: nextActive?.face ?? null,
    bodyConfirmed: nextActive?.body ?? null,
    ...(row.bodyCandidate?.sourceFaceId === profileId ? { bodyCandidate: null } : {}),
  };
}

export function confirmFaceSelection(row: FaceJournal, sheet: CloudFaceSheet): Partial<FaceJournal> {
  const existing = listFaceProfiles(row);
  const matched = existing.find(p => p.id === sheet.id);
  const matchedBody = matched
    ? (matched.body ?? (row.bodyConfirmed?.sourceFaceId === sheet.id ? row.bodyConfirmed : null))
    : null;
  const nextProfiles = matched
    ? existing.map(p => p.id === sheet.id ? { ...p, face: sheet, body: matchedBody } : p)
    : [...existing, { id: sheet.id, label: '인물 ' + (existing.length + 1), face: sheet, body: null, createdAt: Date.now() }];
  return {
    profiles: nextProfiles,
    activeProfileId: sheet.id,
    confirmed: sheet,
    bodyConfirmed: matchedBody,
    ...(row.confirmed?.id === sheet.id ? {} : { bodyCandidate: null }),
    reviewing: false,
  };
}

export function confirmBodySelection(row: FaceJournal, bodySheet: CloudBodySheet): Partial<FaceJournal> {
  const existing = listFaceProfiles(row);
  const nextProfiles = existing.map(p => p.face.id === bodySheet.sourceFaceId ? { ...p, body: bodySheet } : p);
  return {
    profiles: nextProfiles,
    activeProfileId: bodySheet.sourceFaceId,
    bodyConfirmed: bodySheet,
    reviewing: false,
  };
}
