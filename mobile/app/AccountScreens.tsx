import { useState } from 'react';
import { Linking, Platform, StyleSheet, Switch, Text, TextInput, View } from 'react-native';

import { validateEmailAuthInput } from './emailAuthValidation';
import { packs, purchaseOptions, type Store, type Subscription } from './trialPurchase';
import { LanguageSelector, useLocale, type TranslationKey } from './i18n';
import type { WorkItem } from './firstFlow';
import { Icon, type IconName } from './icons';
import { LeftoverCleanup } from './LeftoverCleanup';
import { RemotePurchaseSheet } from './RemotePurchaseSheet';
import { cloudBaseUrl, formatCloudError, isRemoteCloud, legalUrlFor } from './localCloud';
import { accountRowPlan } from './accountRows';
import { SpringPressable } from './motion';
import { readSettings, writeSettings } from './settings';
import { Banner, Button, Screen, SectionTitle, SegmentedControl } from './shell';
import { fontSize, radius, space, touchMin, usePalette, useTightLayout } from './theme';
import { StudioCard } from './visuals';

type AccountPage = 9 | 10 | 11 | 12 | 13;
type OpenPage = AccountPage | 14 | 18;
type SignInMethod = 'apple' | 'google';

export type AccountScreensProps = {
  page: AccountPage;
  onBack: () => void;
  onOpen: (page: OpenPage) => void;
  onSignIn: (method: SignInMethod) => void;
  signInError?: string;
  onConsent: () => void;
  onReport: (reason: string) => void | Promise<void>;
  subscription?: Subscription;
  onPurchase: (id: string, store: Store) => void;
  onRemotePurchase?: (productId: string) => Promise<{ ok: boolean; message?: string }>;
  onRestorePurchases?: () => Promise<{ synced: boolean; tier?: string | null; restoredCount?: number; message?: string }>;
  credits: number;
  /** 실서버 빌드의 서버 잔액. 로그인 전이거나 모르면 null. */
  remoteCredits?: number | null;
  signedIn: boolean;
  /** 지금 화면의 작업 목록. 설정의 남은 파일 정리가 진행 중인 작업을 지키는 데 쓴다. */
  items: readonly WorkItem[];
  remoteSubscriptionTier?: string | null;
  onEmailSignIn?: (input: { email: string; password: string }) => Promise<void>;
  onEmailRegister?: (input: { email: string; password: string; displayName: string }) => Promise<void>;
  onClaimDailyFree?: () => Promise<{ granted: boolean; replayed?: boolean; amount?: number; message?: string }>;
  onSyncSubscription?: () => Promise<{ synced: boolean; tier?: string | null; message?: string }>;
  onOpenCloudManager?: () => void;
};

const store: Store = Platform.OS === 'ios' ? 'app_store' : 'play';

const TIER_LABEL_KEYS: Readonly<Record<string, TranslationKey>> = {
  pro: 'account.tierPro', plus: 'account.tierPlus', starter: 'account.tierStarter',
};

const CONSENT_ITEMS: readonly TranslationKey[] = [
  'account.consentItem1',
  'account.consentItem2',
  'account.consentItem3',
  'account.consentItem4',
];

const REPORT_REASONS: readonly TranslationKey[] = [
  'account.reportReason1',
  'account.reportReason2',
  'account.reportReason3',
  'account.reportReason4',
];

export function AccountScreens(props: AccountScreensProps) {
  switch (props.page) {
    case 9:
      return isRemoteCloud ? (
        <RemotePurchaseSheet onBack={props.onBack} credits={props.remoteCredits ?? 0}
          subscriptionTier={props.remoteSubscriptionTier ?? null}
          onPurchase={props.onRemotePurchase} onRestore={props.onRestorePurchases} />
      ) : (
        <PurchaseSheet onBack={props.onBack} subscription={props.subscription} onPurchase={props.onPurchase} credits={props.credits} />
      );
    case 10:
      return <AccountPage onBack={props.onBack} onOpen={props.onOpen} subscription={props.subscription} credits={props.credits}
        remoteCredits={props.remoteCredits ?? null} signedIn={props.signedIn} items={props.items}
        remoteSubscriptionTier={props.remoteSubscriptionTier} onClaimDailyFree={props.onClaimDailyFree}
        onSyncSubscription={props.onSyncSubscription} onRestorePurchases={props.onRestorePurchases}
        onOpenCloudManager={props.onOpenCloudManager} />;
    case 11:
      return <SignInPage onBack={props.onBack} onSignIn={props.onSignIn} signedIn={props.signedIn}
        signInError={props.signInError} onEmailSignIn={props.onEmailSignIn} onEmailRegister={props.onEmailRegister} />;
    case 12:
      return <ConsentPage onBack={props.onBack} onConsent={props.onConsent} />;
    case 13:
      return <ReportPage onBack={props.onBack} onReport={props.onReport} />;
  }
}

/** 한 줄 선택 항목. 선택 상태는 색에만 기대지 않고 체크 아이콘과 굵은 테두리로 알린다. */
function ChoiceRow(props: {
  label: string;
  selected: boolean;
  role: 'checkbox' | 'radio';
  onPress: () => void;
  detail?: string;
}) {
  const palette = usePalette();
  const tight = useTightLayout();
  return (
    <SpringPressable
      scaleTo={0.985}
      accessibilityRole={props.role}
      accessibilityLabel={props.label}
      accessibilityState={{ checked: props.selected }}
      onPress={props.onPress}
      style={[
        styles.choiceRow,
        tight && styles.stacked,
        { backgroundColor: palette.surface, borderColor: props.selected ? palette.accent : palette.border },
        props.selected && styles.choiceRowSelected,
      ]}
    >
      <View
        style={[
          styles.choiceBox,
          {
            borderColor: props.selected ? palette.accent : palette.textSecondary,
            backgroundColor: props.selected ? palette.accent : 'transparent',
            borderRadius: props.role === 'radio' ? radius.lg : radius.sm,
          },
        ]}
      >
        {props.selected ? <Icon name="check" color={palette.onAccent} size={18} /> : null}
      </View>
      <View style={tight ? styles.stackText : styles.fill}>
        <Text style={[styles.bodyStrong, { color: palette.text }]}>{props.label}</Text>
        {props.detail ? <Text style={[styles.caption, { color: palette.textSecondary }]}>{props.detail}</Text> : null}
      </View>
    </SpringPressable>
  );
}

function StudioGroup({ children }: { children: React.ReactNode }) {
  return <StudioCard style={styles.groupCard}>{children}</StudioCard>;
}

function HeroBadge({ icon }: { icon: IconName }) {
  const palette = usePalette();
  return (
    <View style={[styles.heroBadge, { backgroundColor: palette.surfaceStrong, borderColor: palette.border }]}>
      <Icon name={icon} color={palette.accent} size={24} />
    </View>
  );
}

/** 값 한 줄. 눌러서 이동하는 행이면 onPress를 넘긴다. */
function InfoRow(props: { label: string; icon: IconName; value?: string; last?: boolean; onPress?: () => void }) {
  const palette = usePalette();
  const tight = useTightLayout();
  const content = (
    <>
      <Icon name={props.icon} color={palette.textSecondary} size={22} />
      <Text style={[styles.body, tight ? styles.stackText : styles.fill, { color: palette.text }]}>{props.label}</Text>
      {props.value ? <Text style={[styles.bodyStrong, styles.valueText, !tight && styles.valueRight, { color: palette.text }]}>{props.value}</Text> : null}
      {props.onPress ? <Icon name="caret-right" color={palette.textSecondary} size={18} /> : null}
    </>
  );
  const rowStyle = [styles.infoRow, tight && styles.stacked, !props.last && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.border }];
  if (!props.onPress) {
    return <View style={rowStyle}>{content}</View>;
  }
  return (
    <SpringPressable scaleTo={0.985} accessibilityRole="button" accessibilityLabel={props.label} onPress={props.onPress} style={rowStyle}>
      {content}
    </SpringPressable>
  );
}

/** S9 크레딧 구입 시트. 베타 자리다. 시스템 결제 시트를 부르지 않고 시험 크레딧만 올린다. */
function PurchaseSheet(props: Pick<AccountScreensProps, 'onBack' | 'credits' | 'subscription' | 'onPurchase'>) {
  const palette = usePalette();
  const { t, formatNum } = useLocale();
  const options = purchaseOptions(props.subscription, store);
  const products = [...options.subscriptions, ...packs];
  const [selectedId, setSelectedId] = useState<string>(products[0].id);
  const selected = products.find((product) => product.id === selectedId) ?? products[0];
  const footerLabel = 'label' in selected
    ? `${t('settings.subscription')} · ${t(TIER_LABEL_KEYS[selected.id] ?? 'settings.subscription')}`
    : `${t('account.purchaseTitle')} · ${formatNum(selected.credit)}`;
  return (
    <Screen title={t('account.purchaseTitle')} onBack={props.onBack} footer={
      <Button kind="primary" label={footerLabel} accessibilityHint={t('account.betaNotice')} onPress={() => props.onPurchase(selected.id, store)} />
    }>
      <Banner tone="info" message={t('account.betaNotice')} />
      <PurchaseBalance credits={props.credits} />
      {options.external && <Text style={[styles.bodyStrong, { color: palette.text }]}>{t('settings.subscribed')}</Text>}
      {options.subscriptions.length > 0 && <>
        <SectionTitle>{t('settings.subscription')}</SectionTitle>
        <View style={styles.list}>
          {options.subscriptions.map((offer) => (
            <ChoiceRow key={offer.id} role="radio" label={t(TIER_LABEL_KEYS[offer.id] ?? 'settings.subscription')}
              detail={t('account.creditsValue', { count: formatNum(offer.credit) })}
              selected={offer.id === selected.id} onPress={() => setSelectedId(offer.id)} />
          ))}
        </View>
      </>}
      <SectionTitle>{t('account.purchaseTitle')}</SectionTitle>
      <View style={styles.list}>
        {packs.map((pack) => (
          <ChoiceRow key={pack.id} role="radio" label={t('account.creditsValue', { count: formatNum(pack.credit) })}
            detail={t('account.consentCredit3')} selected={pack.id === selected.id} onPress={() => setSelectedId(pack.id)} />
        ))}
      </View>
      <Text style={[styles.caption, { color: palette.textSecondary }]}>{t('account.noCreditTransfer')}</Text>
    </Screen>
  );
}

function PurchaseBalance({ credits }: { credits: number }) {
  const { t, formatNum } = useLocale();
  const [settings] = useState(readSettings);
  const value = settings.hideBalance ? t('account.hidden') : t('account.creditsValue', { count: formatNum(credits) });
  return <StudioGroup><InfoRow icon="coin" label={t('account.currentBalance')} value={value} last /></StudioGroup>;
}

type RemoteCloudSectionProps = {
  remoteCredits: number;
  hideBalance: boolean;
  remoteSubscriptionTier?: string | null;
  onOpenPurchase: () => void;
  onClaimDailyFree?: AccountScreensProps['onClaimDailyFree'];
  onSyncSubscription?: AccountScreensProps['onSyncSubscription'];
  onRestorePurchases?: AccountScreensProps['onRestorePurchases'];
  onOpenCloudManager?: () => void;
};

function useRemoteSectionActions(props: Pick<RemoteCloudSectionProps, 'onClaimDailyFree' | 'onSyncSubscription' | 'onRestorePurchases'>) {
  const { t, formatNum } = useLocale();
  const [notice, setNotice] = useState<{ tone: 'info' | 'error'; message: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function claimDailyFree() {
    if (!props.onClaimDailyFree || busy) return;
    setBusy(true);
    try {
      const res = await props.onClaimDailyFree();
      if (res.granted) {
        const message = res.replayed ? t('account.dailyFreeAlready') : t('account.dailyFreeGranted', { count: formatNum(res.amount ?? 10) });
        setNotice({ tone: 'info', message });
      } else { setNotice({ tone: 'error', message: res.message ?? t('cloud.genericError') }); }
    } finally { setBusy(false); }
  }

  async function sync() {
    if (!props.onSyncSubscription || busy) return;
    setBusy(true);
    try {
      const res = await props.onSyncSubscription();
      setNotice({ tone: res.synced ? 'info' : 'error', message: res.synced ? t('account.subscriptionSynced') : (res.message ?? t('cloud.genericError')) });
    } finally { setBusy(false); }
  }

  async function restore() {
    if (!props.onRestorePurchases || busy) return;
    setBusy(true);
    try {
      const res = await props.onRestorePurchases();
      if (!res.synced) { setNotice({ tone: 'error', message: res.message ?? t('cloud.genericError') }); return; }
      const count = res.restoredCount ?? 0;
      setNotice({ tone: 'info', message: count > 0 ? t('account.restoreDone', { count: formatNum(count) }) : t('account.restoreEmpty') });
    } finally { setBusy(false); }
  }

  return { notice, claimDailyFree, sync, restore };
}

function RemoteCloudSection(props: RemoteCloudSectionProps) {
  const { t, formatNum } = useLocale();
  const actions = useRemoteSectionActions(props);
  const tierKey = props.remoteSubscriptionTier ? TIER_LABEL_KEYS[props.remoteSubscriptionTier] : undefined;
  const subLabel = tierKey ? t(tierKey) : (props.remoteSubscriptionTier ?? t('account.subscriptionNone'));
  const actionRows: Array<{ key: string; icon: IconName; label: string; value?: string; onPress: () => void }> = [
    { key: 'purchase', icon: 'plus', label: t('settings.addCredits'), onPress: props.onOpenPurchase },
    ...(props.onClaimDailyFree ? [{ key: 'daily', icon: 'sparkles' as const, label: t('account.dailyFreeTitle'), value: t('account.dailyFreeClaim'), onPress: () => void actions.claimDailyFree() }] : []),
    ...(props.onRestorePurchases ? [{ key: 'restore', icon: 'arrow-clockwise' as const, label: t('settings.restorePurchases'), onPress: () => void actions.restore() }] : []),
    ...(props.onSyncSubscription ? [{ key: 'sync', icon: 'arrow-clockwise' as const, label: t('account.subscriptionSync'), onPress: () => void actions.sync() }] : []),
    ...(props.onOpenCloudManager ? [{ key: 'manager', icon: 'user' as const, label: t('account.manageProfile'), onPress: props.onOpenCloudManager }] : []),
  ];
  return (
    <>
      <SectionTitle>{t('settings.credits')}</SectionTitle>
      <StudioGroup>
        <InfoRow icon="sparkles" label={t('settings.remainingCredits')} value={props.hideBalance ? '•••' : formatNum(props.remoteCredits)} />
        <InfoRow icon="star" label={t('settings.subscription')} value={subLabel} />
        {actionRows.map((row, idx) => (
          <InfoRow key={row.key} icon={row.icon} label={row.label} value={row.value} onPress={row.onPress} last={idx === actionRows.length - 1} />
        ))}
      </StudioGroup>
      {actions.notice ? <Banner tone={actions.notice.tone} message={actions.notice.message} /> : null}
    </>
  );
}

function LegalLinksSection() {
  const { locale, t } = useLocale();
  const open = (kind: 'privacy' | 'terms' | 'account-deletion') => {
    void Linking.openURL(legalUrlFor(cloudBaseUrl, kind, locale)).catch(() => undefined);
  };
  return (
    <>
      <SectionTitle>{t('settings.legalSection')}</SectionTitle>
      <StudioGroup>
        <InfoRow icon="info" label={t('settings.privacyPolicy')} onPress={() => open('privacy')} />
        <InfoRow icon="info" label={t('settings.termsOfService')} onPress={() => open('terms')} />
        <InfoRow icon="warning" label={t('settings.accountDeletion')} onPress={() => open('account-deletion')} last />
      </StudioGroup>
    </>
  );
}

function useAccountSettings() {
  const [settings, setSettings] = useState(readSettings);
  const [saveFailed, setSaveFailed] = useState(false);
  function updateHideBalance(hideBalance: boolean) {
    const next = { hideBalance };
    try { writeSettings(next); }
    catch { setSaveFailed(true); return; }
    setSettings(next);
    setSaveFailed(false);
  }
  return { settings, saveFailed, updateHideBalance };
}

/** S10 설정과 시험용 계정·크레딧. */
function AccountPage(props: {
  onBack: () => void;
  onOpen: (page: OpenPage) => void;
  credits: number;
  remoteCredits: number | null;
  subscription?: Subscription;
  signedIn: boolean;
  items: readonly WorkItem[];
  remoteSubscriptionTier?: string | null;
  onClaimDailyFree?: AccountScreensProps['onClaimDailyFree'];
  onSyncSubscription?: AccountScreensProps['onSyncSubscription'];
  onRestorePurchases?: AccountScreensProps['onRestorePurchases'];
  onOpenCloudManager?: () => void;
}) {
  const { t } = useLocale();
  const plan = accountRowPlan(isRemoteCloud, props.remoteCredits);
  const { settings, saveFailed, updateHideBalance } = useAccountSettings();
  return (
    <Screen title={t('settings.title')} onBack={props.onBack}>
      {isRemoteCloud ? null : <Banner tone="info" message={t('account.betaNotice')} />}
      <LanguageSelector />
      <SectionTitle>{t('settings.preferences')}</SectionTitle>
      {plan.hideSwitch ? <StudioGroup><HideBalanceSwitch value={settings.hideBalance} onChange={updateHideBalance} /></StudioGroup> : null}
      {saveFailed ? <Banner tone="info" message={t('account.saveSettingsError')} /> : null}
      {plan.trialSections ? <TrialAccountSections {...props} hideBalance={settings.hideBalance} /> : null}
      {plan.remoteCredits ? (
        <RemoteCloudSection remoteCredits={props.remoteCredits ?? 0} hideBalance={settings.hideBalance}
          remoteSubscriptionTier={props.remoteSubscriptionTier} onOpenPurchase={() => props.onOpen(9)}
          onClaimDailyFree={props.onClaimDailyFree} onSyncSubscription={props.onSyncSubscription}
          onRestorePurchases={props.onRestorePurchases} onOpenCloudManager={props.onOpenCloudManager} />
      ) : isRemoteCloud ? (
        <Button kind="primary" label={t('common.login')} onPress={() => props.onOpen(11)} />
      ) : null}
      <LegalLinksSection />
      <LeftoverCleanup items={props.items} />
    </Screen>
  );
}

/** 시험용 계정·크레딧 줄. 실서버 빌드에서는 가짜 로그인·구입으로 이어져 그리지 않는다. */
function TrialAccountSections(props: Pick<AccountScreensProps, 'onOpen' | 'credits' | 'subscription' | 'signedIn'> & { hideBalance: boolean }) {
  const { t, formatNum } = useLocale();
  const [restoreNotice, setRestoreNotice] = useState(false);
  return (
    <>
      <SectionTitle>{t('settings.account')}</SectionTitle>
      {props.signedIn ? null : <Button kind="primary" label={t('common.login')} onPress={() => props.onOpen(11)} />}
      <StudioGroup>
        <InfoRow icon="user" label={t('detail.myFace')} onPress={() => props.onOpen(18)} />
        <InfoRow icon="paper-plane-right" label={t('settings.consent')} last onPress={() => props.onOpen(12)} />
      </StudioGroup>
      <SectionTitle>{t('settings.credits')}</SectionTitle>
      <StudioGroup>
        <InfoRow icon="sparkles" label={t('settings.remainingCredits')} value={props.hideBalance ? '•••' : formatNum(props.credits)} />
        <InfoRow icon="plus" label={t('settings.addCredits')} onPress={() => props.onOpen(9)} />
        {props.subscription ? <InfoRow icon="star" label={t('settings.subscription')} value={t('settings.subscribed')} /> :
          <InfoRow icon="star" label={t('settings.exploreSubscription')} onPress={() => props.onOpen(9)} />}
        <InfoRow icon="arrow-clockwise" label={t('settings.restorePurchases')} last onPress={() => setRestoreNotice(true)} />
      </StudioGroup>
      {restoreNotice ? <Banner tone="info" message={t('account.betaNotice')} /> : null}
    </>
  );
}

function HideBalanceSwitch(props: { value: boolean; onChange: (value: boolean) => void }) {
  const palette = usePalette();
  const { t } = useLocale();
  const label = t('settings.hideBalance');
  return (
    <SpringPressable
      scaleTo={0.985}
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: props.value }}
      onPress={() => props.onChange(!props.value)}
      style={styles.infoRow}
    >
      <Icon name="sparkles" color={palette.textSecondary} size={22} />
      <Text style={[styles.body, styles.fill, { color: palette.text }]}>{label}</Text>
      <View pointerEvents="none">
        <Switch
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          value={props.value}
          onValueChange={props.onChange}
          trackColor={{ false: palette.controlBorder, true: palette.accent }} ios_backgroundColor={palette.controlBorder}
          thumbColor={props.value ? palette.onAccent : palette.text} />
      </View>
    </SpringPressable>
  );
}

async function runEmailAuthSubmit(
  mode: 'login' | 'register',
  email: string,
  password: string,
  displayName: string,
  locale: 'en' | 'ko' | 'ja' | 'es' | 'ar',
  t: (key: TranslationKey) => string,
  onEmailSignIn?: AccountScreensProps['onEmailSignIn'],
  onEmailRegister?: AccountScreensProps['onEmailRegister'],
): Promise<string> {
  const check = validateEmailAuthInput({ mode, email, password, displayName });
  if (!check.ok) {
    return t(check.code === 'EMAIL_INVALID' ? 'account.emailInvalid'
      : check.code === 'PASSWORD_TOO_SHORT' ? 'account.passwordShort' : 'account.displayNameRequired');
  }
  try {
    if (mode === 'register' && onEmailRegister) {
      await onEmailRegister({ email: check.email, password: check.password, displayName: check.displayName });
    } else if (onEmailSignIn) {
      await onEmailSignIn({ email: check.email, password: check.password });
    }
    return '';
  } catch (cause) {
    return formatCloudError(cause instanceof Error ? cause.message : 'CLOUD_CONNECT_FAILED', locale);
  }
}

function EmailAuthCard(props: {
  onEmailSignIn?: AccountScreensProps['onEmailSignIn'];
  onEmailRegister?: AccountScreensProps['onEmailRegister'];
}) {
  const palette = usePalette();
  const { locale, t } = useLocale();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (busy) return;
    setBusy(true);
    const err = await runEmailAuthSubmit(mode, email, password, displayName, locale, t, props.onEmailSignIn, props.onEmailRegister);
    setError(err);
    setBusy(false);
  }

  return (
    <StudioCard style={styles.emailCard}>
      <SegmentedControl value={mode} onChange={(next) => { setMode(next); setError(''); }} options={[
        { value: 'login', label: t('account.emailTabLogin') },
        { value: 'register', label: t('account.emailTabRegister') },
      ]} />
      <TextInput value={email} onChangeText={setEmail} placeholder={t('account.emailPlaceholder')} placeholderTextColor={palette.textSecondary}
        accessibilityLabel={t('account.emailPlaceholder')} autoCapitalize="none" keyboardType="email-address"
        style={[styles.input, { color: palette.text, borderColor: palette.border, backgroundColor: palette.surface }]} />
      <TextInput value={password} onChangeText={setPassword} placeholder={t('account.passwordPlaceholder')} placeholderTextColor={palette.textSecondary}
        accessibilityLabel={t('account.passwordPlaceholder')} secureTextEntry
        style={[styles.input, { color: palette.text, borderColor: palette.border, backgroundColor: palette.surface }]} />
      {mode === 'register' ? (
        <TextInput value={displayName} onChangeText={setDisplayName} placeholder={t('account.displayNamePlaceholder')} placeholderTextColor={palette.textSecondary}
          accessibilityLabel={t('account.displayNamePlaceholder')}
          style={[styles.input, { color: palette.text, borderColor: palette.border, backgroundColor: palette.surface }]} />
      ) : null}
      {error ? <Banner tone="error" message={error} /> : null}
      <Button kind="primary" disabled={busy} label={t(mode === 'register' ? 'account.emailSubmitRegister' : 'account.emailSubmitLogin')} onPress={() => void submit()} />
    </StudioCard>
  );
}

/** S11 로그인. 버튼은 받은 콜백만 부른다. iOS는 Apple을 위에, Android는 Google만 보인다. */
function SignInPage(props: {
  onBack: () => void;
  onSignIn: (method: SignInMethod) => void;
  signedIn: boolean;
  signInError?: string;
  onEmailSignIn?: AccountScreensProps['onEmailSignIn'];
  onEmailRegister?: AccountScreensProps['onEmailRegister'];
}) {
  const palette = usePalette();
  const { t } = useLocale();
  const appleFirst = Platform.OS === 'ios';
  const apple = (
    <Button key="apple" kind={appleFirst ? 'primary' : 'secondary'} label={t('account.continueApple')} onPress={() => props.onSignIn('apple')} />
  );
  const google = (
    <Button key="google" kind={appleFirst ? 'secondary' : 'primary'} label={t('account.continueGoogle')} onPress={() => props.onSignIn('google')} />
  );
  const buttons = Platform.OS === 'android' ? [google] : appleFirst ? [apple, google] : [google, apple];
  return (
    <Screen title={t('account.signInTitle')} onBack={props.onBack}>
      <View style={styles.hero}>
        <HeroBadge icon="user" />
        <Text accessibilityRole="header" style={[styles.heading, { color: palette.text }]}>
          {t('account.signInHeading')}
        </Text>
        <Text style={[styles.body, { color: palette.textSecondary }]}>{t('account.signInSub')}</Text>
      </View>
      {isRemoteCloud ? null : <Banner tone="info" message={t('account.betaNotice')} />}
      {props.signedIn ? <Banner tone="info" message={t('account.alreadySignedIn')} /> : null}
      {props.signInError ? <Banner tone="error" message={props.signInError} /> : null}
      {(props.onEmailSignIn || props.onEmailRegister) ? (
        <EmailAuthCard onEmailSignIn={props.onEmailSignIn} onEmailRegister={props.onEmailRegister} />
      ) : null}
      <View style={styles.list}>{buttons}</View>
    </Screen>
  );
}

/** S12 동의. 체크 넷을 하나씩 따로 받고 모두 켜져야 진행한다. */
function ConsentPage(props: { onBack: () => void; onConsent: () => void }) {
  const palette = usePalette();
  const { t } = useLocale();
  const [checked, setChecked] = useState<boolean[]>(CONSENT_ITEMS.map(() => false));
  const allChecked = checked.every(Boolean);
  const toggle = (index: number) => setChecked((current) => current.map((value, i) => (i === index ? !value : value)));
  return (
    <Screen
      title={t('account.consentTitle')}
      onBack={props.onBack}
      footer={<Button kind="primary" label={t('account.consentAgreeBtn')} disabled={!allChecked} onPress={props.onConsent} />}
    >
      <View style={styles.hero}>
        <HeroBadge icon="info" />
        <Text accessibilityRole="header" style={[styles.heading, { color: palette.text }]}>
          {t('account.consentHeading')}
        </Text>
      </View>
      <SectionTitle>{t('account.consentSendTitle')}</SectionTitle>
      <Text style={[styles.body, { color: palette.text }]}>{t('account.consentSendBody')}</Text>
      <Text style={[styles.body, { color: palette.textSecondary }]}>{t('account.consentLocalNote')}</Text>
      <SectionTitle>{t('account.consentCreditTitle')}</SectionTitle>
      <Text style={[styles.body, { color: palette.text }]}>{t('account.consentCredit1')}</Text>
      <Text style={[styles.body, { color: palette.text }]}>{t('account.consentCredit2')}</Text>
      <Text style={[styles.body, { color: palette.text }]}>{t('account.consentCredit3')}</Text>
      <View style={styles.list}>
        {CONSENT_ITEMS.map((key, index) => (
          <ChoiceRow key={key} role="checkbox" label={t(key)} selected={checked[index]} onPress={() => toggle(index)} />
        ))}
      </View>
      <Text style={[styles.caption, { color: palette.textSecondary }]}>{t('account.consentDeclineNote')}</Text>
    </Screen>
  );
}

/** S13 신고. 사유를 하나 고르면 보낼 수 있고, 보낸 뒤에는 접수 문구만 보인다. */
function ReportPage(props: { onBack: () => void; onReport: (reason: string) => void | Promise<void> }) {
  const palette = usePalette();
  const { t } = useLocale();
  const [reason, setReason] = useState<TranslationKey | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(false);
  const [sent, setSent] = useState(false);
  async function submit() {
    if (reason === null || submitting) return;
    setSubmitting(true);
    setError(false);
    try {
      await props.onReport(t(reason));
      setSent(true);
    } catch {
      setError(true);
    } finally {
      setSubmitting(false);
    }
  }
  const footer = sent ? (
    <Button kind="primary" label={t('common.close')} onPress={props.onBack} />
  ) : (
    <>
      <Text style={[styles.caption, { color: palette.textSecondary }]}>{t('account.reportNote')}</Text>
      <Button kind="primary" label={t('account.reportSubmit')} disabled={reason === null || submitting} onPress={() => void submit()} />
    </>
  );
  return (
    <Screen title={t('account.reportTitle')} onBack={props.onBack} footer={footer}>
      <View style={styles.hero}>
        <HeroBadge icon="warning" />
        <Text accessibilityRole="header" style={[styles.heading, { color: palette.text }]}>
          {t('account.reportHeading')}
        </Text>
      </View>
      {error ? <Banner tone="error" message={t('cloud.genericError')} /> : null}
      {sent ? (
        <Banner tone="info" message={t('account.reportDone')} />
      ) : (
        <View style={styles.list}>
          {REPORT_REASONS.map((key) => (
            <ChoiceRow key={key} role="radio" label={t(key)} selected={reason === key} onPress={() => setReason(key)} />
          ))}
        </View>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  stackText: { alignSelf: 'stretch' },
  stacked: { flexDirection: 'column', alignItems: 'flex-start' },
  valueText: { flexShrink: 1 },
  valueRight: { textAlign: 'right' },
  list: { gap: space.md },
  emailCard: { padding: space.md, gap: space.sm },
  input: {
    minHeight: touchMin,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    fontSize: fontSize.body,
  },
  groupCard: { paddingVertical: 0, paddingHorizontal: space.md },
  hero: { alignItems: 'center', gap: space.sm },
  heroBadge: { width: 48, height: 48, borderRadius: 24, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center' },
  heading: { fontSize: fontSize.heading, lineHeight: Math.round(fontSize.heading * 1.35), fontWeight: '600', includeFontPadding: false },
  bodyStrong: { fontSize: fontSize.body, lineHeight: Math.round(fontSize.body * 1.55), fontWeight: '600', includeFontPadding: false },
  body: { fontSize: fontSize.body, lineHeight: Math.round(fontSize.body * 1.55), includeFontPadding: false },
  caption: { fontSize: fontSize.caption, lineHeight: Math.round(fontSize.caption * 1.5), includeFontPadding: false },
  choiceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    minHeight: touchMin,
    padding: space.md,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
  },
  choiceRowSelected: { borderWidth: 1.5 },
  choiceBox: { width: 26, height: 26, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    minHeight: touchMin,
    paddingVertical: space.sm,
  },
});
