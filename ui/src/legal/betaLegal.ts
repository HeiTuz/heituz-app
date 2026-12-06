/** 베타 이용 조건의 구성. 본문은 사전의 credits.consent 아래에 있고, 바꾸면 shared/cloud/consentVersion.ts의 판도 올린다. 법 검토 전 초안이다. */
export const BETA_TERMS = [
  { id: "terms", lines: 5 },
  { id: "privacy", lines: 4 },
  { id: "transfer", lines: 5 },
] as const;
