import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { quoteConfirmedStyle } from './localEnrollmentClient';
import { clearCloudSession, readCloudSession, rememberLocalLogin, rememberedLocalLogin, type CloudFaceSheet } from './cloudFaceJournal';
import { formatCloudError, isQuoteFresh, shouldRetryQuoteOnly, type ActionPresentation, type StyleActionState } from './cloudFlowFormat';
import { formatNumber, translate, useLocale, type AppLocale } from './i18n';
import { Icon, IconButton } from './icons';
import { SpringPressable, ThinkingOrb } from './motion';
import { Button, Banner } from './shell';
import { fontSize, radius, space, touchMin, usePalette } from './theme';
import {
  claimDailyFree, fetchStoreSubscription, generateLocal, isRemoteCloud, localCloudEnabled, LocalJobEnded,
  loginLocal, loginWithEmail, logoutCloud, quoteLocal, readLocalBalance, registerWithEmail,
  restoreCloudSession, type CloudSession, type LocalQuote, type SocialAuthMethod,
} from './localCloud';
import { clearDeviceAttestCache, ensureDeviceAttested } from './nativeDeviceAttest';
import { purchaseStoreProduct, restoreStorePurchasesNative } from './nativeStoreBilling';
import type { CloudReceipt } from './firstFlow';
import type { FeedCard } from './presetFeedCore';
import { completeDeletion, finishPendingRemoteAccountDeletion, pendingDeletion, recoverCompletedDeletion } from './localDeletion';

type BusyPhase = '' | 'login' | 'logout' | 'generate';

export function formatQuoteBanner(chargeCredits: number, before: number, locale: AppLocale = 'ko') {
  if (!isRemoteCloud) return '이번 결제 0원 · 서버 시험 차감 ' + chargeCredits + ' · 시험 잔액 ' + before;
  return chargeCredits === 0
    ? translate(locale, 'quote.freeApplied')
    : translate(locale, 'quote.useCreditsBanner', { cost: formatNumber(locale, chargeCredits), have: formatNumber(locale, before) });
}

export function formatAllowanceText(remaining: number, locale: AppLocale = 'ko') {
  if (!isRemoteCloud) return '서버 무료 지원 ' + remaining + '회 남음';
  return remaining > 0
    ? translate(locale, 'quote.freeRemaining', { count: formatNumber(locale, remaining) })
    : translate(locale, 'quote.freeExhausted');
}

export function formatSheetBanner(charge: number, before: number, after: number, locale: AppLocale = 'ko') {
  if (!isRemoteCloud) return '실제 결제 0원 · 서버 시험 차감 ' + charge + ' · 시험 잔액 ' + before + ' → ' + after;
  return charge === 0
    ? translate(locale, 'quote.sheetReceiptFree')
    : translate(locale, 'quote.sheetReceiptPaid', { used: formatNumber(locale, charge), after: formatNumber(locale, after) });
}

export function formatReceiptBanner(receipt: CloudReceipt, locale: AppLocale = 'ko') {
  return isRemoteCloud
    ? translate(locale, 'quote.receipt', { used: formatNumber(locale, receipt.chargedCredits), after: formatNumber(locale, receipt.balanceAfter) })
    : `실제 결제 0원 · 서버 시험 견적 ${receipt.quotedCredits} · 시험 차감 ${receipt.chargedCredits} · 시험 잔액 ${receipt.balanceAfter}`;
}

function useRememberedLogin(restore: () => Promise<void>) {
  const initialRestore = useRef(restore);
  useEffect(() => {
    if (!localCloudEnabled) return;
    const shouldRestore = isRemoteCloud
      ? Boolean(readCloudSession() || pendingDeletion())
      : Boolean(rememberedLocalLogin());
    if (shouldRestore) void initialRestore.current();
  }, []);
}

async function resolveSession(interactive: boolean, method: SocialAuthMethod = 'google'): Promise<CloudSession | null> {
  if (await recoverCompletedDeletion()) return null;
  let next: CloudSession | null = null;
  if (interactive && isRemoteCloud && readCloudSession()) {
    next = await restoreCloudSession();
  }
  if (!next) {
    next = interactive ? await loginLocal(undefined, method) : await restoreCloudSession();
  }
  if (!next) {
    if (!interactive) finishPendingRemoteAccountDeletion();
    return null;
  }
  if (await completeDeletion(next.token, next.accountId)) return null;
  rememberLocalLogin(next.accountId);
  return next;
}

function fetchStyleQuote(token: string, style: FeedCard, ratio: string, path: string, face?: CloudFaceSheet | null) {
  return face ? quoteConfirmedStyle(token, style.id, ratio, face) : quoteLocal(token, style.style.prompt, ratio, path, style.id);
}

function mapStyleActionError(cause: unknown, onSessionExpired: () => void, clearQuote: () => void): string {
  const message = cause instanceof Error ? cause.message : 'CLOUD_CONNECT_FAILED';
  if (message === 'CLOUD_SESSION_REQUIRED') {
    onSessionExpired();
    return 'CLOUD_SESSION_REQUIRED';
  }
  if (message === 'CREDIT_QUOTE_CHANGED') {
    clearQuote();
    return 'CREDIT_QUOTE_CHANGED';
  }
  if (cause instanceof LocalJobEnded) clearQuote();
  return message;
}

type QuoteEntry = { key: string; value: LocalQuote };
type QuoteErrorEntry = { key: string; message: string };
type InFlightQuote = { key: string; promise: Promise<LocalQuote> };

function useStyleBackgroundQuote(
  sessionRef: { current: CloudSession | null },
  selectionRef: { current: QuoteEntry | null },
  setSelection: (next: QuoteEntry | null) => void,
  syncBalance: (token: string, available: number) => void,
  expireSession: () => void,
) {
  const [quotingKey, setQuotingKey] = useState<string | null>(null);
  const [quoteError, setQuoteError] = useState<QuoteErrorEntry | null>(null);
  const seq = useRef(0);
  const inFlight = useRef<InFlightQuote | null>(null);

  function autoQuote(key: string, style: FeedCard, ratio: string, path: string, face?: CloudFaceSheet | null) {
    const active = sessionRef.current;
    if (!active) return () => undefined;
    const existing = selectionRef.current;
    if (existing?.key === key && isQuoteFresh(existing.value.quote)) return () => undefined;
    const mySeq = ++seq.current;
    let canceled = false;
    setQuotingKey(key);
    setQuoteError(current => current?.key === key ? null : current);
    const promise = fetchStyleQuote(active.token, style, ratio, path, face);
    inFlight.current = { key, promise };
    void promise.then((value) => {
      if (inFlight.current?.promise === promise) inFlight.current = null;
      if (canceled || seq.current !== mySeq) return;
      setSelection({ key, value });
      syncBalance(active.token, value.before);
      setQuotingKey(current => current === key ? null : current);
    }, (cause) => {
      if (inFlight.current?.promise === promise) inFlight.current = null;
      if (canceled || seq.current !== mySeq) return;
      setQuotingKey(current => current === key ? null : current);
      const raw = cause instanceof Error ? cause.message : 'CLOUD_CONNECT_FAILED';
      if (raw === 'CLOUD_SESSION_REQUIRED') { expireSession(); return; }
      setQuoteError({ key, message: raw });
    });
    return () => {
      canceled = true;
      if (seq.current === mySeq) seq.current += 1;
      setQuotingKey(current => current === key ? null : current);
    };
  }

  return {
    quotingKey, quoteError, inFlight,
    bumpSeq: () => { seq.current += 1; },
    clearQuoteError: () => setQuoteError(null),
    autoQuote,
  };
}

async function resolveFreshStyleQuote(
  token: string,
  key: string,
  cached: QuoteEntry | null,
  inFlight: InFlightQuote | null,
  style: FeedCard,
  ratio: string,
  path: string,
  face?: CloudFaceSheet | null,
): Promise<{ quote: LocalQuote; updated: boolean }> {
  if (cached?.key === key && isQuoteFresh(cached.value.quote)) return { quote: cached.value, updated: false };
  const pending = inFlight?.key === key ? inFlight.promise : null;
  const waited = pending ? await pending.catch(() => null) : null;
  const quote = waited && isQuoteFresh(waited.quote) ? waited : await fetchStyleQuote(token, style, ratio, path, face);
  return { quote, updated: true };
}

async function submitStyleGeneration(
  active: CloudSession,
  key: string,
  cached: QuoteEntry | null,
  bg: ReturnType<typeof useStyleBackgroundQuote>,
  style: FeedCard,
  ratio: string,
  path: string,
  face: CloudFaceSheet | null | undefined,
  setSelection: (next: QuoteEntry | null) => void,
  syncBalance: (token: string, available: number) => void,
  save: (path: string, receipt: CloudReceipt) => void,
) {
  bg.clearQuoteError();
  const { quote: selected, updated } = await resolveFreshStyleQuote(
    active.token, key, cached, bg.inFlight.current, style, ratio, path, face,
  );
  if (updated) { bg.bumpSeq(); setSelection({ key, value: selected }); syncBalance(active.token, selected.before); }
  if (selected.quote.chargeCredits > selected.before) return;
  const { path: outputPath, receipt } = await generateLocal(active.token, selected);
  syncBalance(active.token, receipt.balanceAfter);
  setSelection(null);
  save(outputPath, receipt);
}

function busyPhaseLabel(phase: BusyPhase, locale: AppLocale): string {
  if (phase === 'login') return translate(locale, 'cloud.loggingIn');
  if (phase === 'logout') return translate(locale, 'cloud.loggingOut');
  if (phase === 'generate') return translate(locale, 'cloud.preparingResult');
  return '';
}

function useStyleActionRunner(
  onExpire: () => void,
  clearSelection: () => void,
) {
  const [error, setError] = useState('');
  const [busyPhase, setBusyPhase] = useState<BusyPhase>('');
  const locked = useRef(false);
  async function run(phase: Exclude<BusyPhase, ''>, fn: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true; setBusyPhase(phase); setError('');
    try { await fn(); }
    catch (cause) { setError(mapStyleActionError(cause, onExpire, clearSelection)); }
    finally { locked.current = false; setBusyPhase(''); }
  }
  return { error, setError, busyPhase, run };
}

function isStoreDisabledError(raw: string): boolean {
  return raw === 'CLOUD_HTTP_404'
    || raw === 'CLOUD_HTTP_503'
    || raw === '로컬 서버 응답 404'
    || raw === '로컬 서버 응답 503';
}

async function fetchSubscriptionOrBalance(token: string): Promise<{ available: number; tier: string | null }> {
  try {
    const sub = await fetchStoreSubscription(token);
    return {
      available: sub.balance.available,
      tier: sub.subscription?.status === 'active' ? sub.subscription.tier : null,
    };
  } catch (cause) {
    const raw = cause instanceof Error ? cause.message : 'CLOUD_CONNECT_FAILED';
    if (!isStoreDisabledError(raw)) throw cause;
    return { available: await readLocalBalance(token), tier: null };
  }
}

async function syncCloudStoreState(
  active: CloudSession | null,
  locale: AppLocale,
  syncBalance: (token: string, available: number) => void,
  setSubscriptionTier: (tier: string | null) => void,
  expireSession: () => void,
): Promise<{ synced: boolean; tier: string | null; message?: string }> {
  if (!active) return { synced: false, tier: null, message: formatCloudError('CLOUD_SESSION_REQUIRED', locale) };
  try {
    const { available, tier } = await fetchSubscriptionOrBalance(active.token);
    syncBalance(active.token, available);
    setSubscriptionTier(tier);
    return { synced: true, tier };
  } catch (cause) {
    const raw = cause instanceof Error ? cause.message : 'CLOUD_CONNECT_FAILED';
    if (raw === 'CLOUD_SESSION_REQUIRED') expireSession();
    return { synced: false, tier: null, message: formatCloudError(raw, locale) };
  }
}

async function claimDailyFreeAction(
  active: CloudSession | null,
  locale: AppLocale,
  syncBalance: (token: string, available: number) => void,
  expireSession: () => void,
  explicitDeviceIdHash?: string,
) {
  if (!active) return { granted: false as const, message: formatCloudError('CLOUD_SESSION_REQUIRED', locale) };
  try {
    const deviceIdHash = explicitDeviceIdHash ?? await ensureDeviceAttested(active.token, active.accountId);
    const res = await claimDailyFree(active.token, deviceIdHash);
    syncBalance(active.token, res.balance.available);
    return { granted: true as const, replayed: res.replayed, amount: res.amount };
  } catch (cause) {
    const raw = cause instanceof Error ? cause.message : 'CLOUD_CONNECT_FAILED';
    if (raw === 'DEVICE_ATTESTATION_REQUIRED') clearDeviceAttestCache(active.accountId);
    if (raw === 'CLOUD_SESSION_REQUIRED') expireSession();
    return { granted: false as const, message: formatCloudError(raw, locale) };
  }
}

async function buyStoreProductAction(
  active: CloudSession | null,
  productId: string,
  locale: AppLocale,
  syncBalance: (token: string, available: number) => void,
  setSubscriptionTier: (tier: string | null) => void,
  expireSession: () => void,
): Promise<{ ok: boolean; message?: string }> {
  if (!active) return { ok: false, message: formatCloudError('CLOUD_SESSION_REQUIRED', locale) };
  try {
    const purchased = await purchaseStoreProduct(active.token, productId);
    syncBalance(active.token, purchased.balance);
    if (productId.includes('.sub.')) {
      const sub = await fetchSubscriptionOrBalance(active.token).catch(() => null);
      if (sub) setSubscriptionTier(sub.tier);
    }
    return { ok: true, message: translate(locale, 'account.purchaseSuccess') };
  } catch (cause) {
    const raw = cause instanceof Error ? cause.message : 'CLOUD_CONNECT_FAILED';
    if (raw === 'CLOUD_SESSION_REQUIRED') expireSession();
    return { ok: false, message: formatCloudError(raw, locale) };
  }
}

async function restorePurchasesAction(
  active: CloudSession | null,
  locale: AppLocale,
  syncBalance: (token: string, available: number) => void,
  setSubscriptionTier: (tier: string | null) => void,
  expireSession: () => void,
): Promise<{ synced: boolean; tier?: string | null; restoredCount?: number; message?: string }> {
  if (!active) return { synced: false, tier: null, message: formatCloudError('CLOUD_SESSION_REQUIRED', locale) };
  try {
    const res = await restoreStorePurchasesNative(active.token);
    syncBalance(active.token, res.balance);
    setSubscriptionTier(res.tier);
    return { synced: true, tier: res.tier, restoredCount: res.restoredCount + res.newlyGrantedCount };
  } catch (cause) {
    const raw = cause instanceof Error ? cause.message : 'CLOUD_CONNECT_FAILED';
    if (raw === 'CLOUD_SESSION_REQUIRED') expireSession();
    return { synced: false, tier: null, message: formatCloudError(raw, locale) };
  }
}

async function performSocialLogin(
  run: (phase: 'login', fn: () => Promise<void>) => Promise<void>,
  setSession: (next: CloudSession | null) => void,
  method: SocialAuthMethod,
): Promise<boolean> {
  let signedIn = false;
  await run('login', async () => {
    const next = await resolveSession(true, method);
    setSession(next);
    signedIn = Boolean(next);
  });
  return signedIn;
}

function useCloudAccountActions(
  sessionRef: { current: CloudSession | null },
  locale: AppLocale,
  syncBalance: (token: string, available: number) => void,
  setSession: (next: CloudSession | null) => void,
  setSubscriptionTier: (tier: string | null) => void,
  expireSession: () => void,
  clearError: () => void,
) {
  return {
    loginEmail: async (input: { email: string; password: string }) => {
      const next = await loginWithEmail(input);
      rememberLocalLogin(next.accountId);
      setSession(next);
      clearError();
    },
    registerEmail: async (input: { email: string; password: string; displayName: string }) => {
      const next = await registerWithEmail(input);
      rememberLocalLogin(next.accountId);
      setSession(next);
      clearError();
    },
    claimDailyFreeNow: (deviceIdHash?: string) =>
      claimDailyFreeAction(sessionRef.current, locale, syncBalance, expireSession, deviceIdHash),
    syncStoreState: () => syncCloudStoreState(sessionRef.current, locale, syncBalance, setSubscriptionTier, expireSession),
    buyStoreProduct: (productId: string) =>
      buyStoreProductAction(sessionRef.current, productId, locale, syncBalance, setSubscriptionTier, expireSession),
    restorePurchasesNow: () =>
      restorePurchasesAction(sessionRef.current, locale, syncBalance, setSubscriptionTier, expireSession),
  };
}

export function useLocalStyleFlow(save: (path: string, receipt: CloudReceipt) => void) {
  const { locale } = useLocale();
  const [session, setSession] = useState<CloudSession | null>(null);
  const [subscriptionTier, setSubscriptionTier] = useState<string | null>(null);
  const [selection, setSelection] = useState<QuoteEntry | null>(null);
  const sessionRef = useRef<CloudSession | null>(null);
  const selectionRef = useRef<QuoteEntry | null>(null);
  sessionRef.current = session;
  selectionRef.current = selection;

  const syncBalance = (token: string, available: number) =>
    setSession(current => current && current.token === token ? { ...current, available } : current);
  const expireRef = useRef<() => void>(() => undefined);
  const bg = useStyleBackgroundQuote(sessionRef, selectionRef, setSelection, syncBalance, () => expireRef.current());
  const clearSessionState = (clearRemote = true) => {
    if (clearRemote && isRemoteCloud) clearCloudSession();
    clearDeviceAttestCache();
    bg.bumpSeq(); bg.clearQuoteError(); setSelection(null); setSubscriptionTier(null); setSession(null);
  };
  const { error: rawError, setError, busyPhase, run } = useStyleActionRunner(() => clearSessionState(true), () => setSelection(null));
  const expireSession = () => { clearSessionState(true); setError('CLOUD_SESSION_REQUIRED'); };
  expireRef.current = expireSession;
  const clearError = () => setError('');
  useRememberedLogin(() => run('login', async () => { setSession(await resolveSession(false)); }));
  const accountActions = useCloudAccountActions(sessionRef, locale, syncBalance, setSession, setSubscriptionTier, expireSession, clearError);
  const busy = busyPhaseLabel(busyPhase, locale);
  const error = rawError ? formatCloudError(rawError, locale) : '';
  return {
    session, selection, busy, generating: busyPhase === 'generate', error, quotingKey: bg.quotingKey, quoteError: bg.quoteError,
    subscriptionTier, ...accountActions,
    autoQuote: bg.autoQuote, expireSession, clearError,
    forget: () => { clearSessionState(false); setError(''); },
    login: (method: SocialAuthMethod = 'google') => performSocialLogin(run, setSession, method),
    logout: () => run('logout', async () => { await logoutCloud(sessionRef.current?.token); clearSessionState(false); }),
    setBalance: (available: number) => setSession(current => current && { ...current, available }),
    generateNow: (key: string, style: FeedCard, ratio: string, path: string, face?: CloudFaceSheet | null) =>
      run('generate', async () => {
        if (!sessionRef.current) return;
        await submitStyleGeneration(
          sessionRef.current, key, selectionRef.current, bg, style, ratio, path, face, setSelection, syncBalance, save,
        );
      }),
  };
}

export function CloudHeaderAction({ flow, onOpenManager, onOpenSettings }: {
  flow: ReturnType<typeof useLocalStyleFlow>; onOpenManager: () => void; onOpenSettings: () => void;
}) {
  const palette = usePalette();
  const { t, formatNum } = useLocale();
  if (flow.session) {
    const count = flow.session.available;
    return <View style={styles.headerRow}>
      <View
        accessible
        accessibilityLabel={t('cloud.creditA11y', { count: formatNum(count) })}
        style={[styles.creditPill, { backgroundColor: palette.surfaceTint, borderColor: palette.border }]}
      >
        <Icon name="coin" color={palette.text} size={16} />
        <Text style={[styles.pillText, { color: palette.text }]}>{formatNum(count)}</Text>
      </View>
      <IconButton name="user" label={t('cloud.settingsA11y')} onPress={onOpenManager} />
      <IconButton name="gear-six" label={t('settings.title')} onPress={onOpenSettings} />
    </View>;
  }
  return <View style={styles.headerRow}>
    <SpringPressable onPress={() => void flow.login()} disabled={!!flow.busy} accessibilityRole="button"
    accessibilityLabel={t('cloud.googleSignIn')} scaleTo={0.97} containerStyle={styles.pillTarget}
    style={[styles.pillTarget, !!flow.busy && styles.pressed]}>
    <View style={[styles.pill, { backgroundColor: palette.accent }]}>
      <Text style={[styles.pillText, styles.loginPillText, { color: palette.onAccent }]}>{flow.busy || t('common.login')}</Text>
    </View>
  </SpringPressable>
    <IconButton name="gear-six" label={t('settings.title')} onPress={onOpenSettings} />
  </View>;
}

function localizedStyleBanner(state: StyleActionState, insufficient: boolean, locale: AppLocale): Pick<ActionPresentation, 'bannerTone' | 'bannerMessage'> {
  if (!state.signedIn) return { bannerTone: null, bannerMessage: '' };
  if (insufficient && state.quote) {
    return {
      bannerTone: 'error',
      bannerMessage: translate(locale, 'quote.insufficientBanner', {
        need: formatNumber(locale, state.quote.chargeCredits),
        have: formatNumber(locale, state.quote.before),
      }),
    };
  }
  if (state.quote) {
    return { bannerTone: 'info', bannerMessage: formatQuoteBanner(state.quote.chargeCredits, state.quote.before, locale) };
  }
  if (state.hasInput && state.quoting) {
    return {
      bannerTone: 'info',
      bannerMessage: state.isRemote
        ? translate(locale, 'quote.checkingCost', { have: formatNumber(locale, state.available) })
        : `실제 결제 0원 · 시험 잔액 ${state.available}`,
    };
  }
  return {
    bannerTone: 'info',
    bannerMessage: state.isRemote
      ? translate(locale, 'quote.balanceBanner', { have: formatNumber(locale, state.available) })
      : `실제 결제 0원 · 시험 잔액 ${state.available}`,
  };
}

function localizedStyleButton(state: StyleActionState, insufficient: boolean, locale: AppLocale): Pick<ActionPresentation, 'buttonLabel' | 'buttonDisabled'> {
  if (state.busy) return { buttonLabel: state.busy, buttonDisabled: true };
  if (!state.signedIn) {
    return { buttonLabel: state.isRemote ? translate(locale, 'quote.loginToStart') : translate(locale, 'common.login'), buttonDisabled: false };
  }
  if (!state.hasInput) return { buttonLabel: translate(locale, 'choice.title'), buttonDisabled: false };
  if (insufficient && state.quote) {
    return { buttonLabel: translate(locale, 'quote.insufficientBtn', { credits: formatNumber(locale, state.quote.chargeCredits) }), buttonDisabled: true };
  }
  if (state.quote) {
    const label = state.quote.chargeCredits === 0
      ? translate(locale, 'quote.makeFree')
      : translate(locale, 'quote.makeWithCredits', { credits: formatNumber(locale, state.quote.chargeCredits) });
    return { buttonLabel: label, buttonDisabled: false };
  }
  return { buttonLabel: translate(locale, state.quoteError ? 'common.retry' : 'detail.generate'), buttonDisabled: false };
}

function describeLocalizedStyleAction(state: StyleActionState, locale: AppLocale): ActionPresentation {
  const insufficient = Boolean(state.signedIn && state.hasInput && state.quote && state.quote.chargeCredits > state.quote.before);
  const banner = localizedStyleBanner(state, insufficient, locale);
  const button = localizedStyleButton(state, insufficient, locale);
  const rawError = state.actionError || state.quoteError;
  return { ...banner, ...button, errorMessage: rawError ? formatCloudError(rawError, locale) : '', insufficient };
}

function useAutoQuoteEffect(
  flow: ReturnType<typeof useLocalStyleFlow>,
  style: FeedCard,
  path: string | null,
  ratio: string,
  face?: CloudFaceSheet | null,
) {
  const hasInput = Boolean(path || face);
  const key = JSON.stringify([style.id, ratio, face?.id ?? path]);
  const latest = useRef({ flow, style, path, ratio, face });
  latest.current = { flow, style, path, ratio, face };
  const sessionToken = flow.session?.token ?? '';
  const prevRef = useRef({ sessionToken, key, hasInput });
  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = { sessionToken, key, hasInput };
    if (prev.key !== key || prev.hasInput !== hasInput || (!prev.sessionToken && Boolean(sessionToken))) {
      latest.current.flow.clearError();
    }
    if (!sessionToken || !hasInput) return;
    const { flow: currentFlow, style: currentStyle, ratio: currentRatio, path: currentPath, face: currentFace } = latest.current;
    return currentFlow.autoQuote(key, currentStyle, currentRatio, currentPath ?? '', currentFace);
  }, [sessionToken, key, hasInput]);
  return { hasInput, key };
}

export function LocalFooter({ flow, style, path, ratio, pick, face }: {
  flow: ReturnType<typeof useLocalStyleFlow>; style: FeedCard; path: string | null; ratio: string; pick: () => void; face?: CloudFaceSheet | null;
}) {
  const palette = usePalette();
  const { locale, t } = useLocale();
  const { hasInput, key } = useAutoQuoteEffect(flow, style, path, ratio, face);
  const quote = flow.selection?.key === key ? flow.selection.value : null;
  const quoteSummary = quote ? { chargeCredits: quote.quote.chargeCredits, before: quote.before } : null;
  const quoteError = flow.quoteError?.key === key ? flow.quoteError.message : '';
  const ui = describeLocalizedStyleAction({
    signedIn: Boolean(flow.session), hasInput, isRemote: isRemoteCloud,
    available: flow.session?.available ?? 0, quote: quoteSummary,
    quoting: flow.quotingKey === key, quoteError, busy: flow.busy, actionError: flow.error,
  }, locale);
  const retryQuote = shouldRetryQuoteOnly({ signedIn: Boolean(flow.session), hasInput, quote: quoteSummary, quoteError });
  const action = !flow.session ? () => { void flow.login(); } : !hasInput ? pick
    : retryQuote ? () => { flow.clearError(); flow.autoQuote(key, style, ratio, path ?? '', face); }
      : () => flow.generateNow(key, style, ratio, path ?? '', face);
  return <>
    {flow.generating && (
      <ThinkingOrb compact title={t('cloud.atelierTitle')} subtitle={t('cloud.atelierSub')} />
    )}
    {!flow.generating && ui.bannerTone && !!ui.bannerMessage && <Banner tone={ui.bannerTone} message={ui.bannerMessage} />}
    {!!ui.errorMessage && <Banner tone="error" message={ui.errorMessage} />}
    <Button label={ui.buttonLabel} kind="primary" icon="sparkles" disabled={ui.buttonDisabled} onPress={action} />
    {isRemoteCloud && !flow.session && (
      <Text style={[styles.caption, { color: palette.textSecondary }]}>{t('cloud.legalNote')}</Text>
    )}
  </>;
}

const styles = StyleSheet.create({
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  pillTarget: { minHeight: touchMin, minWidth: touchMin, justifyContent: 'center' },
  pill: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.xs, minHeight: 32,
    paddingVertical: space.xs, paddingHorizontal: space.md, borderRadius: radius.sm,
  },
  creditPill: {
    flexDirection: 'row', alignItems: 'center', gap: space.xs, minHeight: 32,
    paddingVertical: space.xs, paddingHorizontal: space.sm, borderRadius: radius.sm, borderWidth: StyleSheet.hairlineWidth,
  },
  pillText: {
    fontSize: fontSize.caption, lineHeight: 16, fontWeight: '600',
    fontVariant: ['tabular-nums'], letterSpacing: 0.4, includeFontPadding: false,
  },
  loginPillText: { paddingLeft: 0.4 },
  pressed: { opacity: 0.7 },
  caption: {
    fontSize: fontSize.caption, lineHeight: Math.round(fontSize.caption * 1.4),
    textAlign: 'center', marginTop: space.xs, includeFontPadding: false,
  },
});
