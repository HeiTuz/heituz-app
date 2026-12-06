/** 베타 약관 문구가 바뀌면 함께 올린다. 렌더러도 읽으므로 zod를 들이지 않는다. */
export const BETA_CONSENT_VERSION = 'beta-20261125';
/** 서버가 기록으로 받는 판. 옛 판은 구버전 앱의 로그인이 깨지지 않게 받기만 하고, 크레딧·분할 가드는 현재 판만 인정한다. */
export const ACCEPTED_CONSENT_VERSIONS = ['beta-20261103', 'beta-20261119', BETA_CONSENT_VERSION] as const;
