import type { ComponentProps, ReactNode } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';

import type { BeautyId, FidelityId, MakeupId } from './faceModel';
import { toImageUri } from './firstFlow';
import { useLocale, type TranslationKey } from './i18n';
import { Icon } from './icons';
import { localCloudEnabled } from './localCloud';
import { SpringPressable } from './motion';
import { fontSize, radius, space, usePalette } from './theme';
import { StudioCard } from './visuals';

const FIDELITY_LABEL_KEYS: Record<FidelityId, TranslationKey> = {
  strict: 'face.fidelity.strict',
  standard: 'face.fidelity.standard',
};

const CUT_LABEL_KEYS: readonly TranslationKey[] = ['cut.front', 'cut.left', 'cut.right'];
const CUT_GUIDE_KEYS: readonly TranslationKey[] = ['cut.frontGuide', 'cut.leftGuide', 'cut.rightGuide'];

export function beautyLabelKey(id: BeautyId): TranslationKey {
  return `face.beauty.${id}`;
}

export function beautyDescKey(id: BeautyId): TranslationKey {
  return `face.beauty.${id}.desc`;
}

export function makeupLabelKey(id: MakeupId): TranslationKey {
  return `face.makeup.${id}`;
}

export function makeupDescKey(id: MakeupId): TranslationKey {
  return `face.makeup.${id}.desc`;
}

export function fidelityLabelKey(id: FidelityId): TranslationKey {
  return FIDELITY_LABEL_KEYS[id];
}

export function cutLabelKey(index: number): TranslationKey {
  return CUT_LABEL_KEYS[index] ?? 'cut.front';
}

export function cutGuideKey(index: number): TranslationKey {
  return CUT_GUIDE_KEYS[index] ?? 'cut.frontGuide';
}

/** S14~S18 내 얼굴 화면이 함께 쓰는 줄·사진 부품. */
type IconName = ComponentProps<typeof Icon>['name'];

export function BodyText(props: { children: string; secondary?: boolean }) {
  const palette = usePalette();
  return (
    <Text style={[styles.text, { color: props.secondary ? palette.textSecondary : palette.text }]}>
      {props.children}
    </Text>
  );
}

/** 화면의 첫 줄. 큰 제목 하나가 위계의 맨 위다. */
export function Heading(props: { children: string }) {
  const palette = usePalette();
  return (
    <Text accessibilityRole="header" style={[styles.heading, { color: palette.text }]}>
      {props.children}
    </Text>
  );
}

/** 아이콘 한 칸과 글. 안내를 줄 단위로 훑게 한다. */
export function InfoRow(props: { icon: IconName; children: ReactNode }) {
  const palette = usePalette();
  return (
    <View style={styles.infoRow}>
      <View style={styles.infoIcon}>
        <Icon name={props.icon} color={palette.accent} size={28} />
      </View>
      <View style={styles.infoBody}>{props.children}</View>
    </View>
  );
}

/** 값을 보여 주는 한 줄. 이름은 작게, 값은 크게. */
export function SummaryRow(props: { icon: IconName; label: string; value: string }) {
  const palette = usePalette();
  return (
    <StudioCard style={styles.summaryRow}>
      <View
        accessible
        accessibilityLabel={props.label + ' ' + props.value}
        style={styles.summaryInner}
      >
        <Icon name={props.icon} color={palette.accent} size={26} />
        <View style={styles.infoBody}>
          <Text style={[styles.caption, { color: palette.textSecondary }]}>{props.label}</Text>
          <Text style={[styles.rowValue, { color: palette.text }]}>{props.value}</Text>
        </View>
      </View>
    </StudioCard>
  );
}

/** 눌러서 이동하는 한 줄. 강조 버튼이 없는 화면의 주 동작 목록이다. */
export function ActionRow(props: { icon: IconName; label: string; onPress: () => void }) {
  const palette = usePalette();
  return (
    <SpringPressable
      scaleTo={0.985}
      accessibilityRole="button"
      accessibilityLabel={props.label}
      onPress={props.onPress}
      style={[styles.actionRow, { borderColor: palette.border, backgroundColor: palette.surface }]}
    >
      <Icon name={props.icon} color={palette.text} size={24} />
      <Text style={[styles.rowValue, styles.infoBody, { color: palette.text }]}>{props.label}</Text>
      <Icon name="caret-right" color={palette.textSecondary} size={20} />
    </SpringPressable>
  );
}

export function PhotoFrame(props: { path: string; label: string }) {
  const palette = usePalette();
  const { locale } = useLocale();
  return (
    <View style={[styles.frame, { backgroundColor: palette.surface, borderColor: palette.border }]}>
      <Image
        source={{ uri: toImageUri(props.path) }}
        resizeMode="cover"
        style={styles.fill}
        accessibilityLabel={props.label}
        accessibilityIgnoresInvertColors
      />
      {!localCloudEnabled && (
        <View style={styles.badge}>
          <Text style={styles.badgeText}>{locale === 'ko' ? '시험용' : 'Preview'}</Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  caption: { fontSize: fontSize.caption, lineHeight: Math.round(fontSize.caption * 1.5), includeFontPadding: false },
  frame: { width: '100%', aspectRatio: 3 / 4, borderRadius: radius.card, borderWidth: 1, overflow: 'hidden' },
  infoBody: { flex: 1, gap: space.xs },
  rowValue: { fontSize: fontSize.title, lineHeight: Math.round(fontSize.title * 1.45), includeFontPadding: false },
  actionRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 56,
    borderWidth: 1, borderRadius: radius.card, paddingHorizontal: space.md, paddingVertical: space.sm,
  },
  badge: {
    position: 'absolute', top: space.sm, left: space.sm, maxWidth: '95%', minHeight: 24,
    borderRadius: radius.pill, backgroundColor: 'rgba(17,16,21,0.72)',
    paddingHorizontal: space.sm, paddingVertical: 3, justifyContent: 'center',
  },
  badgeText: { fontSize: 11, lineHeight: 15, letterSpacing: 0.4, fontWeight: '600', color: '#fff', includeFontPadding: false },
  fill: { flex: 1 },
  heading: { fontSize: fontSize.hero, lineHeight: Math.round(fontSize.hero * 1.25), fontWeight: '600', letterSpacing: -0.5, textAlign: 'center', includeFontPadding: false },
  infoIcon: { width: 32, height: 25, alignItems: 'center', justifyContent: 'center' },
  infoRow: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md },
  summaryRow: { minHeight: 56 },
  summaryInner: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  text: { fontSize: fontSize.body, lineHeight: Math.round(fontSize.body * 1.55), includeFontPadding: false },
});

export const faceStyles = styles;
