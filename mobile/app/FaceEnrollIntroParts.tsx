import { StyleSheet, Text, View } from 'react-native';
import type { accessFromChoice } from './captureGuide';
import { BodyText, Heading, InfoRow } from './faceParts';
import { useLocale } from './i18n';
import { Icon } from './icons';
import { SpringPressable } from './motion';
import { Button, Screen, SectionTitle } from './shell';
import { fontSize, radius, space, usePalette } from './theme';
import { useAndroidBack } from './useAndroidBack';
import { StudioCard } from './visuals';

export function EnrollInfo({ cloud: _cloud }: { cloud: boolean }) {
  const palette = usePalette();
  const { t } = useLocale();
  return (
    <>
      <View style={styles.hero}>
        <View style={[styles.heroIcon, { backgroundColor: palette.surfaceStrong, borderColor: palette.border }]}>
          <Icon name="user" color={palette.accent} size={44} />
        </View>
        <Heading>{t('enroll.introTitle')}</Heading>
        <Text style={[styles.lead, { color: palette.textSecondary }]}>{t('enroll.introLead')}</Text>
      </View>
      <StudioCard style={styles.infoCard}>
        <InfoRow icon="image">
          <SectionTitle>{t('enroll.photoRuleTitle')}</SectionTitle>
          <BodyText>{t('enroll.photoRuleBody')}</BodyText>
        </InfoRow>
        <InfoRow icon="check-circle">
          <SectionTitle>{t('enroll.storageTitle')}</SectionTitle>
          <BodyText>{t('enroll.storageBody')}</BodyText>
        </InfoRow>
        <InfoRow icon="info">
          <BodyText>{t('enroll.cloudNote')}</BodyText>
          <BodyText secondary>{t('enroll.styleSendNote')}</BodyText>
          <BodyText secondary>{t('enroll.onDeviceNote')}</BodyText>
        </InfoRow>
        <InfoRow icon="warning-circle">
          <BodyText>{t('enroll.accessoriesNote')}</BodyText>
        </InfoRow>
      </StudioCard>
    </>
  );
}

export function ConsentRow(props: { agreed: boolean; onToggle: () => void }) {
  const palette = usePalette();
  const { t } = useLocale();
  const label = t('enroll.consentOwnFace');
  return (
    <SpringPressable
      scaleTo={0.985}
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked: props.agreed }}
      onPress={() => props.onToggle()}
      style={[
        styles.checkRow,
        props.agreed && styles.checkRowAgreed,
        { borderColor: props.agreed ? palette.accent : palette.border, backgroundColor: palette.surface },
      ]}
    >
      <View style={[styles.checkBox, { borderColor: palette.accent, backgroundColor: props.agreed ? palette.accent : 'transparent' }]}>
        {props.agreed ? <Icon name="check" color={palette.onAccent} size={20} /> : null}
      </View>
      <Text style={[styles.consentText, { color: palette.text }]}>{label}</Text>
    </SpringPressable>
  );
}

export function CameraAccessChoice({ active, onBack, onChoice, onSkip }: {
  active: boolean; onBack: () => void; onChoice: (choice: Parameters<typeof accessFromChoice>[0]) => void; onSkip: () => void;
}) {
  const { t } = useLocale();
  useAndroidBack(active, onBack);
  return <Screen title={t('enroll.cameraTitle')} onBack={onBack}>
    <Button label={t('enroll.enableCamera')} kind="primary" onPress={() => onChoice("grant")} />
    <Button label={t('enroll.cameraDenied')} onPress={() => onChoice("deny")} />
    <Button label={t('enroll.noCamera')} onPress={() => onChoice("none")} />
    <Button label={t('enroll.maybeLater')} onPress={onSkip} />
  </Screen>;
}

const styles = StyleSheet.create({
  checkBox: { width: 26, height: 26, borderRadius: radius.pill, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  checkRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 56,
    borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.lg, padding: space.md,
  },
  checkRowAgreed: { borderWidth: 1.5 },
  consentText: { flex: 1, fontSize: fontSize.body, lineHeight: Math.round(fontSize.body * 1.5), includeFontPadding: false },
  hero: { alignItems: 'center', gap: space.md, paddingTop: space.sm },
  heroIcon: { width: 92, height: 92, borderRadius: 46, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  infoCard: { gap: space.lg },
  lead: { fontSize: fontSize.title, lineHeight: Math.round(fontSize.title * 1.55), textAlign: 'center', includeFontPadding: false },
});
