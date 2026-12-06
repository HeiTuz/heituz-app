import { useState } from 'react';
import { AccessibilityInfo, Platform, StyleSheet, Text } from 'react-native';

import { useAppDialog } from './AppDialog';
import { formatBytes, type OrphanReport } from './editStore';
import type { WorkItem } from './firstFlow';
import { useLocale } from './i18n';
import { removeOrphans, scanOrphans } from './previewFiles';
import { Banner, Button, SectionTitle } from './shell';
import { fontSize, usePalette } from './theme';

function Summary({ report }: { report: OrphanReport }) {
  const palette = usePalette();
  const { t, formatNum } = useLocale();
  if (report.block) return <Banner tone="info" message={t(report.block === 'unreadable' ? 'settings.leftoverUnreadable' : 'settings.leftoverQuarantined')} />;
  const message = report.files.length === 0
    ? t('settings.leftoverNone')
    : t('settings.leftoverFound', { count: formatNum(report.files.length), size: formatBytes(report.bytes) });
  return <Text style={[styles.body, { color: palette.text }]}>{message}</Text>;
}

/**
 * 설정의 남은 파일 정리. 작업 목록에 없는 결과 사진·영상 파일의 개수와 용량을 보이고, 사용자가 누르고 확인한 뒤에만 지운다.
 * 자동으로 지우지 않는다. 목록을 못 읽었거나 격리된 목록이 있으면 버튼을 끄고 이유를 보인다.
 */
export function LeftoverCleanup({ items }: { items: readonly WorkItem[] }) {
  const { t, formatNum } = useLocale();
  const dialog = useAppDialog();
  const [report, setReport] = useState(() => scanOrphans(items));
  const [removed, setRemoved] = useState<number | null>(null);
  const clean = () => {
    const gone = removeOrphans(items, report.files.map(({ name }) => name));
    setReport(scanOrphans(items));
    setRemoved(gone);
    // Android는 아래 Banner의 live region이 읽는다. 둘 다 부르면 두 번 읽힌다.
    if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(t(gone > 0 ? 'settings.cleanDone' : 'settings.cleanFailed', { count: formatNum(gone) }));
  };
  const confirm = () => dialog({
    title: t('settings.cleanConfirmTitle'),
    message: t('settings.cleanConfirmMsg', { count: formatNum(report.files.length), size: formatBytes(report.bytes) }),
    actions: [{ label: t('common.delete'), onPress: clean }, { label: t('common.cancel'), kind: 'primary' }],
  });
  return <>
    <SectionTitle>{t('settings.storage')}</SectionTitle>
    <Summary report={report} />
    <Button kind="secondary" label={t('settings.cleanLeftovers')} disabled={Boolean(report.block) || report.files.length === 0} onPress={confirm} />
    {removed === null ? null : <Banner tone="info" message={t(removed > 0 ? 'settings.cleanDone' : 'settings.cleanFailed', { count: formatNum(removed) })} />}
  </>;
}

const styles = StyleSheet.create({
  body: { fontSize: fontSize.body, lineHeight: Math.round(fontSize.body * 1.55), includeFontPadding: false },
});
