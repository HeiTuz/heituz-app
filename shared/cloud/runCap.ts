/** 1회 실행 크레딧 상한의 기본값은 플랜 월 지급량의 10%다(정본 9절 23번). 크레딧만 센다. zod를 들이지 않아 렌더러가 직접 쓴다. */
export const RUN_CAP_DEFAULT_RATIO = 0.1;
export const defaultRunCreditCap = (monthlyGrant: number): number => Math.max(1, Math.floor(monthlyGrant * RUN_CAP_DEFAULT_RATIO));
