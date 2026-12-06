import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useLocale, type AppLocale, type TranslationKey } from './i18n';
import { Icon } from './icons';
import { SpringPressable } from './motion';
import {
  DEFAULT_REMOTE_STORE_CATALOG,
  mergeCatalogWithNativePrices,
  loadStoreProducts,
  type StoreProductDisplay,
} from './nativeStoreBilling';
import { readSettings } from './settings';
import { Banner, Button, Screen, SectionTitle } from './shell';
import { fontSize, radius, space, touchMin, usePalette, useTightLayout } from './theme';
import { StudioCard } from './visuals';

export type RemotePurchaseSheetProps = {
  onBack: () => void;
  credits: number;
  subscriptionTier: string | null;
  onPurchase?: (productId: string) => Promise<{ ok: boolean; message?: string }>;
  onRestore?: () => Promise<{ synced: boolean; tier?: string | null; restoredCount?: number; message?: string }>;
};

type PurchaseNotice = { tone: 'info' | 'error'; message: string };

const TIER_LABEL_KEYS: Readonly<Record<string, TranslationKey>> = {
  pro: 'account.tierPro',
  plus: 'account.tierPlus',
  starter: 'account.tierStarter',
};

function useStoreCatalog(locale: AppLocale) {
  const [products, setProducts] = useState<StoreProductDisplay[]>(() =>
    mergeCatalogWithNativePrices(DEFAULT_REMOTE_STORE_CATALOG, null, locale),
  );
  const [loadingPrices, setLoadingPrices] = useState(true);
  useEffect(() => {
    let alive = true;
    setLoadingPrices(true);
    void loadStoreProducts({ locale })
      .then((loaded) => { if (alive) setProducts(loaded); })
      .catch(() => { if (alive) setProducts(mergeCatalogWithNativePrices(DEFAULT_REMOTE_STORE_CATALOG, null, locale)); })
      .finally(() => { if (alive) setLoadingPrices(false); });
    return () => { alive = false; };
  }, [locale]);
  return { products, loadingPrices };
}

function useRemotePurchaseActions(
  selectedId: string,
  onPurchase?: RemotePurchaseSheetProps['onPurchase'],
  onRestore?: RemotePurchaseSheetProps['onRestore'],
) {
  const { t, formatNum } = useLocale();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<PurchaseNotice | null>(null);

  async function runPurchase() {
    if (!onPurchase || busy || !selectedId) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await onPurchase(selectedId);
      setNotice({ tone: res.ok ? 'info' : 'error', message: res.message ?? t(res.ok ? 'account.purchaseSuccess' : 'cloud.genericError') });
    } finally { setBusy(false); }
  }

  async function runRestore() {
    if (!onRestore || busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await onRestore();
      if (!res.synced) {
        setNotice({ tone: 'error', message: res.message ?? t('cloud.genericError') });
        return;
      }
      const count = res.restoredCount ?? 0;
      const message = count > 0 ? t('account.restoreDone', { count: formatNum(count) }) : t('account.restoreEmpty');
      setNotice({ tone: 'info', message });
    } finally { setBusy(false); }
  }

  return { busy, notice, runPurchase, runRestore };
}

function RemoteBalanceCard({ credits, subscriptionTier }: { credits: number; subscriptionTier: string | null }) {
  const palette = usePalette();
  const tight = useTightLayout();
  const { t, formatNum } = useLocale();
  const [settings] = useState(readSettings);
  const balanceText = settings.hideBalance ? t('account.hidden') : t('account.creditsValue', { count: formatNum(credits) });
  const tierKey = subscriptionTier ? TIER_LABEL_KEYS[subscriptionTier] : undefined;
  const tierText = tierKey ? t(tierKey) : (subscriptionTier ?? t('account.subscriptionNone'));
  return (
    <StudioCard style={styles.groupCard}>
      <View style={[styles.infoRow, tight && styles.stacked, { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.border }]}>
        <Icon name="coin" color={palette.textSecondary} size={22} />
        <Text style={[styles.body, tight ? styles.stackText : styles.fill, { color: palette.text }]}>{t('account.currentBalance')}</Text>
        <Text style={[styles.bodyStrong, !tight && styles.valueRight, { color: palette.text }]}>{balanceText}</Text>
      </View>
      <View style={[styles.infoRow, tight && styles.stacked]}>
        <Icon name="star" color={palette.textSecondary} size={22} />
        <Text style={[styles.body, tight ? styles.stackText : styles.fill, { color: palette.text }]}>{t('settings.subscription')}</Text>
        <Text style={[styles.bodyStrong, !tight && styles.valueRight, { color: palette.text }]}>{tierText}</Text>
      </View>
    </StudioCard>
  );
}

function ProductOptionRow(props: { label: string; detail: string; selected: boolean; onPress: () => void }) {
  const palette = usePalette();
  const tight = useTightLayout();
  return (
    <SpringPressable
      scaleTo={0.985}
      accessibilityRole="radio"
      accessibilityLabel={`${props.label} · ${props.detail}`}
      accessibilityState={{ checked: props.selected }}
      onPress={props.onPress}
      style={[
        styles.choiceRow,
        tight && styles.stacked,
        { backgroundColor: palette.surface, borderColor: props.selected ? palette.accent : palette.border },
        props.selected && styles.choiceRowSelected,
      ]}
    >
      <View style={[
        styles.choiceBox,
        { borderColor: props.selected ? palette.accent : palette.textSecondary, backgroundColor: props.selected ? palette.accent : 'transparent' },
      ]}>
        {props.selected ? <Icon name="check" color={palette.onAccent} size={18} /> : null}
      </View>
      <View style={tight ? styles.stackText : styles.fill}>
        <Text style={[styles.bodyStrong, { color: palette.text }]}>{props.label}</Text>
        <Text style={[styles.caption, { color: palette.textSecondary }]}>{props.detail}</Text>
      </View>
    </SpringPressable>
  );
}

function ProductGroupSection(props: {
  title: string;
  items: ReadonlyArray<StoreProductDisplay>;
  loadingPrices: boolean;
  selectedId: string;
  onSelect: (id: string) => void;
}) {
  const { t, formatNum } = useLocale();
  if (props.items.length === 0) return null;
  return (
    <>
      <SectionTitle>{props.title}</SectionTitle>
      <View style={styles.list}>
        {props.items.map((item) => {
          const priceText = props.loadingPrices && !item.hasNativePrice ? t('account.storePriceLoading') : item.displayPrice;
          const creditsText = t('account.creditsValue', { count: formatNum(item.credits) });
          const label = item.kind === 'subscription'
            ? t(TIER_LABEL_KEYS[item.tier ?? ''] ?? 'settings.subscription')
            : t('account.storePackLabel', { credits: formatNum(item.credits) });
          const detail = item.kind === 'subscription' ? `${creditsText} · ${priceText}` : priceText;
          return <ProductOptionRow key={item.id} label={label} detail={detail} selected={item.id === props.selectedId} onPress={() => props.onSelect(item.id)} />;
        })}
      </View>
    </>
  );
}

function RemotePurchaseFooter(props: {
  selected: StoreProductDisplay | undefined;
  loadingPrices: boolean;
  busy: boolean;
  notice: PurchaseNotice | null;
  canPurchase: boolean;
  canRestore: boolean;
  onPurchase: () => void;
  onRestore: () => void;
}) {
  const { t, formatNum } = useLocale();
  const priceLabel = props.selected
    ? (props.loadingPrices && !props.selected.hasNativePrice ? t('account.storePriceLoading') : props.selected.displayPrice)
    : '';
  const targetName = !props.selected ? ''
    : props.selected.kind === 'subscription'
      ? t(TIER_LABEL_KEYS[props.selected.tier ?? ''] ?? 'settings.subscription')
      : formatNum(props.selected.credits);
  const buyLabel = props.selected ? `${t('account.purchaseTitle')} · ${targetName} (${priceLabel})` : t('account.purchaseTitle');
  return (
    <>
      {props.notice ? <Banner tone={props.notice.tone} message={props.notice.message} /> : null}
      <Button kind="primary" label={buyLabel} disabled={props.busy || !props.canPurchase || !props.selected} onPress={props.onPurchase} />
      {props.canRestore ? (
        <Button kind="secondary" label={t('account.restorePurchasesBtn')} disabled={props.busy} onPress={props.onRestore} />
      ) : null}
    </>
  );
}

/** 실서버 스토어 인앱결제(App Store / Play Billing) 시트. */
export function RemotePurchaseSheet(props: RemotePurchaseSheetProps) {
  const palette = usePalette();
  const { locale, t } = useLocale();
  const { products, loadingPrices } = useStoreCatalog(locale);
  const [selectedId, setSelectedId] = useState<string>(DEFAULT_REMOTE_STORE_CATALOG[0]?.id ?? '');
  const selected = products.find((item) => item.id === selectedId) ?? products[0];
  const actions = useRemotePurchaseActions(selected?.id ?? selectedId, props.onPurchase, props.onRestore);
  const subscriptions = products.filter((item) => item.kind === 'subscription');
  const packs = products.filter((item) => item.kind === 'pack');
  return (
    <Screen
      title={t('account.purchaseTitle')}
      onBack={props.onBack}
      footer={
        <RemotePurchaseFooter
          selected={selected}
          loadingPrices={loadingPrices}
          busy={actions.busy}
          notice={actions.notice}
          canPurchase={Boolean(props.onPurchase)}
          canRestore={Boolean(props.onRestore)}
          onPurchase={() => void actions.runPurchase()}
          onRestore={() => void actions.runRestore()}
        />
      }
    >
      <Banner tone="info" message={t('account.storeSubtitle')} />
      <RemoteBalanceCard credits={props.credits} subscriptionTier={props.subscriptionTier} />
      <ProductGroupSection title={t('settings.subscription')} items={subscriptions} loadingPrices={loadingPrices} selectedId={selected?.id ?? ''} onSelect={setSelectedId} />
      <ProductGroupSection title={t('account.purchaseTitle')} items={packs} loadingPrices={loadingPrices} selectedId={selected?.id ?? ''} onSelect={setSelectedId} />
      <Text style={[styles.caption, { color: palette.textSecondary }]}>{t('account.noCreditTransfer')}</Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  stackText: { alignSelf: 'stretch' },
  stacked: { flexDirection: 'column', alignItems: 'flex-start' },
  valueRight: { textAlign: 'right' },
  list: { gap: space.md },
  groupCard: { paddingVertical: 0, paddingHorizontal: space.md },
  infoRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: touchMin, paddingVertical: space.sm },
  bodyStrong: { fontSize: fontSize.body, lineHeight: Math.round(fontSize.body * 1.55), fontWeight: '600', includeFontPadding: false },
  body: { fontSize: fontSize.body, lineHeight: Math.round(fontSize.body * 1.55), includeFontPadding: false },
  caption: { fontSize: fontSize.caption, lineHeight: Math.round(fontSize.caption * 1.5), includeFontPadding: false },
  choiceRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: touchMin,
    padding: space.md, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth,
  },
  choiceRowSelected: { borderWidth: 1.5 },
  choiceBox: { width: 26, height: 26, borderRadius: radius.lg, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
});
