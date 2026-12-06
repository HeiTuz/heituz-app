import assert from 'node:assert/strict';
import test from 'node:test';
import {
  describeEnrollmentAction,
  describeStyleAction,
  formatCloudError,
  isQuoteFresh,
  QUOTE_FRESH_MARGIN_MS,
  shouldRetryQuoteOnly,
} from './cloudFlowFormat';

test('formatCloudError는 주요 서버 오류 코드와 타임아웃을 한국어 안내로 변환한다', () => {
  const cases: ReadonlyArray<[string, RegExp]> = [
    ['CREDIT_INSUFFICIENT_BALANCE', /크레딧이 부족/],
    ['CLOUD_STYLE_MULTI_PERSON_UNSUPPORTED', /여러 사람/],
    ['CLOUD_TEMPLATE_OPTION_INVALID', /옵션/],
    ['CLOUD_CONSENT_REQUIRED', /동의/],
    ['CLOUD_CREDIT_BETA_REQUIRED', /베타/],
    ['CLOUD_INPUT_INVALID', /입력 사진/],
    ['CLOUD_BODY_TOO_LARGE', /용량/],
    ['ENROLLMENT_SHEET_LIMIT_EXCEEDED', /한도/],
    ['CLOUD_SESSION_REQUIRED', /세션이 만료/],
    ['CREDIT_QUOTE_CHANGED', /금액이 바뀌/],
    ['CLOUD_JOB_NOT_FOUND', /작업을 찾지 못/],
    ['CLOUD_RESULT_NOT_FOUND', /보관 기간/],
    ['AbortError', /시간이 초과/],
    ['The operation was aborted.', /시간이 초과/],
  ];
  for (const [code, pattern] of cases) {
    assert.match(formatCloudError(code), pattern, code);
  }
  assert.equal(formatCloudError('사진을 열지 못했어요.'), '사진을 열지 못했어요.');
  assert.match(formatCloudError('   '), /다시 시도/);
});

test('isQuoteFresh는 만료 여유 시간(3초)을 기준으로 유효한 견적만 통과시킨다', () => {
  const now = 1_700_000_000_000;
  assert.equal(isQuoteFresh({ expiresAt: now + QUOTE_FRESH_MARGIN_MS + 1 }, now), true);
  assert.equal(isQuoteFresh({ expiresAt: now + QUOTE_FRESH_MARGIN_MS }, now), false);
  assert.equal(isQuoteFresh({ expiresAt: now - 100 }, now), false);
  assert.equal(isQuoteFresh({ expiresAt: Number.NaN }, now), false);
  assert.equal(isQuoteFresh(null, now), false);
  assert.equal(isQuoteFresh(undefined, now), false);
});

test('스타일 1단계 액션은 로그인·입력·로딩·무료·유료·크레딧 부족 상태를 즉시 반영한다', () => {
  const base = {
    signedIn: true, hasInput: true, isRemote: true, available: 20,
    quote: null, quoting: false, quoteError: '', busy: '', actionError: '',
  };

  const guest = describeStyleAction({ ...base, signedIn: false });
  assert.equal(guest.buttonLabel, 'Google로 로그인하고 시작하기');
  assert.equal(guest.buttonDisabled, false);
  assert.equal(guest.bannerTone, null);

  const noPhoto = describeStyleAction({ ...base, hasInput: false });
  assert.equal(noPhoto.buttonLabel, '사진 고르기');
  assert.equal(noPhoto.bannerMessage, '보유 크레딧 20');

  const loading = describeStyleAction({ ...base, quoting: true });
  assert.equal(loading.bannerMessage, '비용 확인 중 · 보유 20 크레딧');
  assert.equal(loading.buttonLabel, '만들기');
  assert.equal(loading.buttonDisabled, false);

  const free = describeStyleAction({ ...base, quote: { chargeCredits: 0, before: 20 } });
  assert.equal(free.buttonLabel, '무료로 만들기');
  assert.equal(free.buttonDisabled, false);

  const paid = describeStyleAction({ ...base, quote: { chargeCredits: 9, before: 20 } });
  assert.equal(paid.bannerTone, 'info');
  assert.equal(paid.bannerMessage, '사용 크레딧 9 · 보유 20');
  assert.equal(paid.buttonLabel, '9 크레딧으로 만들기');
  assert.equal(paid.buttonDisabled, false);

  const short = describeStyleAction({ ...base, quote: { chargeCredits: 9, before: 3 } });
  assert.equal(short.insufficient, true);
  assert.equal(short.bannerTone, 'error');
  assert.equal(short.bannerMessage, '크레딧이 부족해요 · 필요 9 · 보유 3');
  assert.equal(short.buttonLabel, '크레딧 부족 (9 크레딧 필요)');
  assert.equal(short.buttonDisabled, true);

  const failed = describeStyleAction({ ...base, quoteError: 'CLOUD_BODY_TOO_LARGE' });
  assert.equal(failed.buttonLabel, '다시 시도');
  assert.match(failed.errorMessage, /용량/);
  assert.equal(shouldRetryQuoteOnly({ signedIn: true, hasInput: true, quote: null, quoteError: 'CLOUD_BODY_TOO_LARGE' }), true);
  assert.equal(shouldRetryQuoteOnly({ signedIn: true, hasInput: true, quote: { chargeCredits: 9, before: 20 }, quoteError: 'CLOUD_BODY_TOO_LARGE' }), false);
  assert.equal(shouldRetryQuoteOnly({ signedIn: true, hasInput: true, quote: null, quoteError: '' }), false);
  assert.equal(shouldRetryQuoteOnly({ signedIn: false, hasInput: true, quote: null, quoteError: 'err' }), false);

  const active = describeStyleAction({ ...base, busy: '결과 준비 중' });
  assert.equal(active.buttonLabel, '결과 준비 중');
  assert.equal(active.buttonDisabled, true);
});

test('얼굴 등록 1단계 액션은 무료 등록·유료·부족·재생성 상태를 구분한다', () => {
  const base = {
    kind: 'face' as const, isRemote: true, remaining: 1,
    quote: null, quoting: true, quoteError: '', busy: false, actionError: '', hasCandidate: false,
  };

  const freeEarly = describeEnrollmentAction(base);
  assert.equal(freeEarly.bannerMessage, '무료 등록 1회 남음 · 이번 생성 0 크레딧');
  assert.equal(freeEarly.buttonLabel, '무료로 내 얼굴 만들기');
  assert.equal(freeEarly.buttonDisabled, false);

  const freeRetry = describeEnrollmentAction({ ...base, quote: { chargeCredits: 0, before: 10 }, quoting: false, hasCandidate: true });
  assert.equal(freeRetry.buttonLabel, '다시 생성');
  assert.equal(freeRetry.buttonDisabled, false);

  const paidLoading = describeEnrollmentAction({ ...base, remaining: 0, quoting: true });
  assert.equal(paidLoading.bannerMessage, '비용 확인 중');
  assert.equal(paidLoading.buttonLabel, '내 얼굴 만들기');
  assert.equal(paidLoading.buttonDisabled, false);

  const paid = describeEnrollmentAction({ ...base, remaining: 0, quoting: false, quote: { chargeCredits: 9, before: 20 } });
  assert.equal(paid.bannerMessage, '무료 등록 소진 · 사용 크레딧 9 · 보유 20');
  assert.equal(paid.buttonLabel, '9 크레딧으로 내 얼굴 만들기');
  assert.equal(paid.buttonDisabled, false);

  const short = describeEnrollmentAction({ ...base, remaining: 0, quoting: false, quote: { chargeCredits: 9, before: 2 } });
  assert.equal(short.insufficient, true);
  assert.equal(short.bannerTone, 'error');
  assert.equal(short.buttonLabel, '크레딧 부족 (9 크레딧 필요)');
  assert.equal(short.buttonDisabled, true);
});

test('체형 등록 1단계 액션은 무료·유료·부족 상태 버튼과 안내를 반환한다', () => {
  const base = {
    kind: 'body' as const, isRemote: true, remaining: 1,
    quote: null, quoting: false, quoteError: '', busy: false, actionError: '', hasCandidate: false,
  };

  const free = describeEnrollmentAction({ ...base, quote: { chargeCredits: 0, before: 5 } });
  assert.equal(free.buttonLabel, '무료로 체형 만들기');
  assert.equal(free.buttonDisabled, false);

  const paid = describeEnrollmentAction({ ...base, remaining: 0, quote: { chargeCredits: 9, before: 12 } });
  assert.equal(paid.bannerMessage, '무료 등록 소진 · 사용 크레딧 9 · 보유 12');
  assert.equal(paid.buttonLabel, '9 크레딧으로 체형 만들기');
  assert.equal(paid.buttonDisabled, false);

  const short = describeEnrollmentAction({ ...base, remaining: 0, quote: { chargeCredits: 9, before: 4 } });
  assert.equal(short.buttonLabel, '크레딧 부족 (9 크레딧 필요)');
  assert.equal(short.buttonDisabled, true);
});

test('formatCloudError는 새 CLOUD_* 코드와 CLOUD_HTTP_<n>을 생 코드로 두지 않고 모르는 문자열은 그대로 둔다', () => {
  for (const locale of ['ko', 'en'] as const) {
    for (const code of ['CLOUD_TIMEOUT', 'CLOUD_JOB_RECHECK', 'CLOUD_GOOGLE_UNSUPPORTED', 'CLOUD_RESULT_IMAGE_UNREADABLE']) {
      assert.notEqual(formatCloudError(code, locale), code, code + locale);
    }
    assert.match(formatCloudError('CLOUD_HTTP_503', locale), /503/);
  }
  assert.equal(formatCloudError('UNKNOWN_THING'), 'UNKNOWN_THING');
});
