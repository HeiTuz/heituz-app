import { translate, type AppLocale, type TranslationKey } from './i18nCore';

export const QUOTE_FRESH_MARGIN_MS = 3_000;

export type QuoteSummary = {
  chargeCredits: number;
  before: number;
};

export type StyleActionState = {
  signedIn: boolean;
  hasInput: boolean;
  isRemote: boolean;
  available: number;
  quote: QuoteSummary | null;
  quoting: boolean;
  quoteError: string;
  busy: string;
  actionError: string;
};

export type EnrollmentActionState = {
  kind: 'face' | 'body';
  isRemote: boolean;
  remaining: number | null;
  quote: QuoteSummary | null;
  quoting: boolean;
  quoteError: string;
  busy: boolean;
  actionError: string;
  hasCandidate: boolean;
};

export type ActionPresentation = {
  bannerTone: 'info' | 'error' | null;
  bannerMessage: string;
  errorMessage: string;
  buttonLabel: string;
  buttonDisabled: boolean;
  insufficient: boolean;
};

const CLOUD_ERROR_KEYS: Readonly<Record<string, TranslationKey>> = {
  CLOUD_SESSION_REQUIRED: 'cloud.sessionExpired',
  CREDIT_QUOTE_CHANGED: 'cloud.priceChanged',
  CREDIT_QUOTE_INVALID: 'cloud.quoteExpired',
  CREDIT_INSUFFICIENT_BALANCE: 'cloud.insufficient',
  CLOUD_STYLE_MULTI_PERSON_UNSUPPORTED: 'cloud.multiPerson',
  CLOUD_TEMPLATE_OPTION_INVALID: 'cloud.invalidOption',
  CLOUD_CONSENT_REQUIRED: 'cloud.consentRequired',
  CLOUD_CREDIT_BETA_REQUIRED: 'cloud.betaRequired',
  CLOUD_INPUT_INVALID: 'cloud.invalidInput',
  CLOUD_BODY_TOO_LARGE: 'cloud.tooLarge',
  ENROLLMENT_SHEET_LIMIT_EXCEEDED: 'cloud.sheetLimit',
  CLOUD_JOB_NOT_FOUND: 'cloud.jobNotFound',
  CLOUD_RESULT_NOT_FOUND: 'cloud.resultExpired',
  CLOUD_CONNECT_FAILED: 'cloud.connecting',
  CLOUD_TIMEOUT: 'cloud.timeout',
  CLOUD_DISABLED: 'cloud.disabled',
  CLOUD_GOOGLE_UNSUPPORTED: 'cloud.googleUnsupported',
  CLOUD_APPLE_UNSUPPORTED: 'cloud.appleUnsupported',
  CLOUD_JOB_ENDED: 'cloud.jobEnded',
  CLOUD_JOB_RECHECK: 'cloud.jobRecheck',
  CLOUD_SETTLEMENT_UNCONFIRMED: 'cloud.settlementUnconfirmed',
  CLOUD_SHEET_SETTLEMENT: 'cloud.sheetSettlement',
  CLOUD_ENROLL_SETTLEMENT: 'cloud.enrollSettlement',
  CLOUD_ENROLL_ENDED: 'cloud.enrollEnded',
  CLOUD_ENROLL_RECHECK: 'cloud.enrollRecheck',
  CLOUD_RESULT_IMAGE_UNREADABLE: 'cloud.imageUnreadable',
  CLOUD_RESULT_VIDEO_UNREADABLE: 'cloud.videoUnreadable',
  CLOUD_SHEET_EXPIRED: 'cloud.sheetExpired',
  CLOUD_FACE_CLOSED: 'cloud.faceClosed',
  CLOUD_CHECK_CONNECTION: 'cloud.checkConnection',
  CLOUD_LOGIN_RESPONSE_INVALID: 'cloud.loginResponse',
  CLOUD_LOGIN_SESSION_INVALID: 'cloud.loginSession',
  CLOUD_DELETE_TARGET_MISMATCH: 'cloud.deleteTarget',
  CLOUD_DELETE_ACCOUNT_UNCHECKED: 'cloud.deleteAccountState',
  CLOUD_DELETE_PENDING: 'cloud.deletePending',
  AUTH_EMAIL_ALREADY_EXISTS: 'cloud.emailAlreadyExists',
  AUTH_INVALID_CREDENTIALS: 'cloud.invalidCredentials',
  CLOUD_ACCOUNT_SUSPENDED: 'cloud.accountSuspended',
  DEVICE_ATTESTATION_REQUIRED: 'cloud.deviceAttestRequired',
  DEVICE_DAILY_LIMIT: 'cloud.deviceDailyLimit',
  REPEAT_REFUND_BLOCKED: 'cloud.repeatRefundBlocked',
  GLOBAL_DAILY_LIMIT: 'cloud.globalDailyLimit',
  ALREADY_GRANTED_TODAY: 'cloud.alreadyGrantedToday',
  DEVICE_ATTEST_UNSUPPORTED: 'cloud.deviceAttestUnsupported',
  STORE_PURCHASE_CANCELLED: 'cloud.storePurchaseCancelled',
  STORE_PURCHASE_PENDING: 'cloud.storePurchasePending',
  STORE_BILLING_UNAVAILABLE: 'cloud.storeBillingUnavailable',
  STORE_VERIFIER_NOT_CONFIGURED: 'cloud.storeBillingUnavailable',
  STORE_PRODUCT_NOT_FOUND: 'cloud.storeProductNotFound',
  STORE_PRODUCT_UNKNOWN: 'cloud.storeProductNotFound',
  STORE_RECEIPT_INVALID: 'cloud.storeReceiptInvalid',
  STORE_RECEIPT_MISMATCH: 'cloud.storeReceiptInvalid',
  STORE_TRANSACTION_NOT_GRANTABLE: 'cloud.storeReceiptInvalid',
  STORE_DUPLICATE_SUBSCRIPTION: 'cloud.storeDuplicateSubscription',
  STORE_TRANSACTION_OWNED_BY_OTHER: 'cloud.storeOwnedByOther',
  STORE_SUBSCRIPTION_OWNED_BY_OTHER: 'cloud.storeOwnedByOther',
  STORE_SUBSCRIPTION_EXPIRED: 'cloud.storeSubscriptionExpired',
};

export function isQuoteFresh(quote: { expiresAt: number } | null | undefined, now = Date.now()): boolean {
  return Boolean(quote && Number.isFinite(quote.expiresAt) && quote.expiresAt > now + QUOTE_FRESH_MARGIN_MS);
}

export function formatCloudError(message: string, locale: AppLocale = 'ko'): string {
  const trimmed = message.trim();
  if (!trimmed) return translate(locale, 'cloud.genericError');
  const key = CLOUD_ERROR_KEYS[trimmed];
  if (key) return translate(locale, key);
  const http = /^CLOUD_HTTP_(\d+)$/.exec(trimmed);
  if (http) return translate(locale, 'cloud.serverStatus', { status: http[1] });
  if (trimmed === 'AbortError' || /\baborted\b/i.test(trimmed)) return translate(locale, 'cloud.timeout');
  return trimmed;
}

function styleBanner(
  state: StyleActionState,
  insufficient: boolean,
  locale: AppLocale,
): Pick<ActionPresentation, 'bannerTone' | 'bannerMessage'> {
  if (!state.signedIn) return { bannerTone: null, bannerMessage: '' };
  if (insufficient && state.quote) {
    const msg = translate(locale, 'quote.insufficientBanner', { need: state.quote.chargeCredits, have: state.quote.before });
    return { bannerTone: 'error', bannerMessage: msg };
  }
  if (state.quote) {
    const { chargeCredits, before } = state.quote;
    if (!state.isRemote && locale === 'ko') {
      return { bannerTone: 'info', bannerMessage: `이번 결제 0원 · 서버 시험 차감 ${chargeCredits} · 시험 잔액 ${before}` };
    }
    const msg = chargeCredits === 0
      ? translate(locale, 'quote.freeApplied')
      : translate(locale, 'quote.useCreditsBanner', { cost: chargeCredits, have: before });
    return { bannerTone: 'info', bannerMessage: msg };
  }
  if (state.hasInput && state.quoting) {
    const msg = !state.isRemote && locale === 'ko'
      ? `실제 결제 0원 · 시험 잔액 ${state.available}`
      : translate(locale, 'quote.checkingCost', { have: state.available });
    return { bannerTone: 'info', bannerMessage: msg };
  }
  const msg = !state.isRemote && locale === 'ko'
    ? `실제 결제 0원 · 시험 잔액 ${state.available}`
    : translate(locale, 'quote.balanceBanner', { have: state.available });
  return { bannerTone: 'info', bannerMessage: msg };
}

function styleButton(
  state: StyleActionState,
  insufficient: boolean,
  locale: AppLocale,
): Pick<ActionPresentation, 'buttonLabel' | 'buttonDisabled'> {
  if (state.busy) return { buttonLabel: state.busy, buttonDisabled: true };
  if (!state.signedIn) {
    const label = !state.isRemote && locale === 'ko' ? '시험 계정 동의하고 로그인' : translate(locale, 'quote.loginToStart');
    return { buttonLabel: label, buttonDisabled: false };
  }
  if (!state.hasInput) return { buttonLabel: translate(locale, 'edit.choosePhoto'), buttonDisabled: false };
  if (insufficient && state.quote) {
    return { buttonLabel: translate(locale, 'quote.insufficientBtn', { credits: state.quote.chargeCredits }), buttonDisabled: true };
  }
  if (state.quote) {
    const label = state.quote.chargeCredits === 0
      ? translate(locale, 'quote.makeFree')
      : translate(locale, 'quote.makeWithCredits', { credits: state.quote.chargeCredits });
    return { buttonLabel: label, buttonDisabled: false };
  }
  return { buttonLabel: translate(locale, state.quoteError ? 'common.retry' : 'detail.generate'), buttonDisabled: false };
}

export function shouldRetryQuoteOnly(
  state: Pick<StyleActionState, 'signedIn' | 'hasInput' | 'quote' | 'quoteError'>,
): boolean {
  return Boolean(state.signedIn && state.hasInput && !state.quote && state.quoteError);
}

export function describeStyleAction(state: StyleActionState, locale: AppLocale = 'ko'): ActionPresentation {
  const insufficient = Boolean(state.signedIn && state.hasInput && state.quote && state.quote.chargeCredits > state.quote.before);
  const banner = styleBanner(state, insufficient, locale);
  const button = styleButton(state, insufficient, locale);
  const rawError = state.actionError || state.quoteError;
  return { ...banner, ...button, errorMessage: rawError ? formatCloudError(rawError, locale) : '', insufficient };
}

function enrollmentBanner(
  state: EnrollmentActionState,
  insufficient: boolean,
  isFree: boolean,
  locale: AppLocale,
): Pick<ActionPresentation, 'bannerTone' | 'bannerMessage'> {
  if (insufficient && state.quote) {
    const msg = translate(locale, 'quote.insufficientBanner', { need: state.quote.chargeCredits, have: state.quote.before });
    return { bannerTone: 'error', bannerMessage: msg };
  }
  if (isFree) {
    if (!state.isRemote && state.quote && locale === 'ko') {
      return { bannerTone: 'info', bannerMessage: `이번 결제 0원 · 서버 시험 차감 0 · 시험 잔액 ${state.quote.before}` };
    }
    const msg = state.remaining !== null && state.remaining > 0
      ? translate(locale, 'quote.freeRemaining', { count: state.remaining })
      : translate(locale, 'quote.freeApplied');
    return { bannerTone: 'info', bannerMessage: msg };
  }
  if (state.quote) {
    const { chargeCredits, before } = state.quote;
    if (!state.isRemote && locale === 'ko') {
      return { bannerTone: 'info', bannerMessage: `이번 결제 0원 · 서버 시험 차감 ${chargeCredits} · 시험 잔액 ${before}` };
    }
    const key: TranslationKey = state.remaining === 0 ? 'quote.freeUsedUpBanner' : 'quote.useCreditsBanner';
    return { bannerTone: 'info', bannerMessage: translate(locale, key, { cost: chargeCredits, have: before }) };
  }
  if (state.quoting) return { bannerTone: 'info', bannerMessage: translate(locale, 'quote.checkingShort') };
  if (state.remaining === 0) {
    const msg = !state.isRemote && locale === 'ko' ? '서버 무료 지원 0회 남음' : translate(locale, 'quote.freeExhausted');
    return { bannerTone: 'info', bannerMessage: msg };
  }
  return { bannerTone: null, bannerMessage: '' };
}

function enrollmentButton(
  state: EnrollmentActionState,
  insufficient: boolean,
  isFree: boolean,
  locale: AppLocale,
): Pick<ActionPresentation, 'buttonLabel' | 'buttonDisabled'> {
  const retryFace = state.kind === 'face' && state.hasCandidate;
  if (state.busy) return { buttonLabel: translate(locale, 'quote.preparing'), buttonDisabled: true };
  if (insufficient && state.quote) {
    return { buttonLabel: translate(locale, 'quote.insufficientBtn', { credits: state.quote.chargeCredits }), buttonDisabled: true };
  }
  if (isFree) {
    const key: TranslationKey = retryFace ? 'quote.regenerate' : state.kind === 'face' ? 'quote.makeFaceFree' : 'quote.makeBodyFree';
    return { buttonLabel: translate(locale, key), buttonDisabled: false };
  }
  if (state.quote) {
    const key: TranslationKey = retryFace ? 'quote.regenerateCredits' : state.kind === 'face' ? 'quote.makeFaceCredits' : 'quote.makeBodyCredits';
    return { buttonLabel: translate(locale, key, { credits: state.quote.chargeCredits }), buttonDisabled: false };
  }
  if (state.quoteError) return { buttonLabel: translate(locale, 'common.retry'), buttonDisabled: false };
  const key: TranslationKey = retryFace ? 'quote.regenerate' : state.kind === 'face' ? 'quote.makeFace' : 'quote.makeBody';
  return { buttonLabel: translate(locale, key), buttonDisabled: false };
}

export function describeEnrollmentAction(state: EnrollmentActionState, locale: AppLocale = 'ko'): ActionPresentation {
  const insufficient = Boolean(state.quote && state.quote.chargeCredits > state.quote.before);
  const isFree = (state.quote !== null && state.quote.chargeCredits === 0)
    || (state.quote === null && state.remaining !== null && state.remaining > 0);
  const banner = enrollmentBanner(state, insufficient, isFree, locale);
  const button = enrollmentButton(state, insufficient, isFree, locale);
  const rawError = state.actionError || state.quoteError;
  return { ...banner, ...button, errorMessage: rawError ? formatCloudError(rawError, locale) : '', insufficient };
}
