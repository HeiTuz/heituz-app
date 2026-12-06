export type AccountRowPlan = {
  /** 체험용 계정·크레딧·구독 묶음 전체. */
  trialSections: boolean;
  /** 서버 잔액 한 줄(실서버 빌드 전용). */
  remoteCredits: boolean;
  /** 잔액 가리기 스위치. 가릴 잔액이 있을 때만 보인다. */
  hideSwitch: boolean;
};

/** 설정 화면이 어떤 줄을 그릴지 정한다. remoteBalance가 null이면 로그인 전이거나 잔액을 아직 모르는 상태다. */
export function accountRowPlan(isRemote: boolean, remoteBalance: number | null): AccountRowPlan {
  if (!isRemote) return { trialSections: true, remoteCredits: false, hideSwitch: true };
  const known = remoteBalance !== null;
  return { trialSections: false, remoteCredits: known, hideSwitch: known };
}
