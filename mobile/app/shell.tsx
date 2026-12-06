import type { ReactNode } from 'react';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { Animated, Image, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { LayoutChangeEvent, StyleProp, ViewStyle } from 'react-native';

import { TABS, toImageUri } from './firstFlow';
import type { TabId } from './firstFlow';
import { useLocale, type TranslationKey } from './i18n';
import { ScreenReveal, SpringPressable, useReducedMotion } from './motion';
import { fontSize, radius, space, touchMin, useAppLayout, usePalette, useTightLayout } from './theme';
import { BrandRabbitIcon, Icon, IconButton, type IconName } from './icons';

export const HeaderAccessory = createContext<ReactNode>(null);

function ScreenHeader(props: {
  title: string;
  onBack?: () => void;
  dismiss?: boolean;
  headerAction?: ReactNode;
  accessory: ReactNode;
}) {
  const palette = usePalette();
  const { t } = useLocale();
  const controls = Boolean(props.accessory || props.headerAction);
  return (
    <View style={[styles.header, { borderColor: palette.border, backgroundColor: palette.background }]}>
      <View style={[styles.headerSide, controls && styles.headerLeading]}>
        {props.onBack ? (
          <IconButton name={props.dismiss ? 'x' : 'caret-left'} label={props.dismiss ? t('common.close') : t('common.back')} onPress={props.onBack} />
        ) : null}
      </View>
      <View style={[styles.headerTitleWrap, controls && styles.leadingTitleWrap, controls && !props.onBack && styles.leadingTitleFlush]}>
        {!props.onBack && (
          <>
            <BrandRabbitIcon size={34} color={palette.text} />
            <View style={[styles.brandRule, { backgroundColor: palette.border }]} />
          </>
        )}
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          style={[styles.headerTitleText, !controls && styles.headerTitleCentered, { color: palette.text }]}
        >
          {props.title}
        </Text>
      </View>
      <View style={[styles.headerEnd, !controls && styles.headerSide]}>{props.headerAction}{props.accessory}</View>
    </View>
  );
}

/** 화면 셸. 헤더, 본문 하나(세로 스크롤), 선택 고정 하단 행 3행 (11.2절). */
export function Screen(props: {
  title: string;
  onBack?: () => void;
  dismiss?: boolean;
  headerAction?: ReactNode;
  fixedTop?: ReactNode;
  listBody?: boolean;
  onRefresh?: () => void;
  refreshing?: boolean;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const palette = usePalette();
  const accessory = useContext(HeaderAccessory);
  const [bounds, setBounds] = useState<{ width: number; height: number }>();
  const layout = useAppLayout(bounds);
  const scrollFooter = layout.compactHeight && !props.listBody;
  const width = [styles.contentWidth, { maxWidth: layout.contentMaxWidth }];
  return (
    <View onLayout={(event) => setBounds(event.nativeEvent.layout)} style={[styles.fill, { backgroundColor: palette.background }]}>
      <ScreenHeader title={props.title} onBack={props.onBack} dismiss={props.dismiss} headerAction={props.headerAction} accessory={accessory} />
      {props.fixedTop && <View style={[{ paddingHorizontal: space.lg, paddingTop: space.sm }, ...width]}>{props.fixedTop}</View>}
      <ScreenReveal style={styles.fill}>
        {props.listBody ? (
          <View style={[styles.fill, { paddingHorizontal: space.lg, paddingTop: space.md }, ...width]}>{props.children}</View>
        ) : (
          <ScrollView
            style={styles.fill}
            contentContainerStyle={[styles.body, { paddingLeft: space.lg, paddingRight: space.lg }, ...width]}
            refreshControl={props.onRefresh ? <RefreshControl refreshing={Boolean(props.refreshing)} onRefresh={props.onRefresh} tintColor={palette.text} colors={[palette.accent]} /> : undefined}
          >
            {props.children}
            {scrollFooter && <View style={styles.actions}>{props.footer}</View>}
          </ScrollView>
        )}
      </ScreenReveal>
      {props.footer && !scrollFooter ? (
        <View style={[styles.footer, { borderTopColor: palette.border, backgroundColor: palette.background, paddingLeft: space.lg, paddingRight: space.lg }, ...width]}>
          {props.footer}
        </View>
      ) : null}
    </View>
  );
}

function useSlidingPosition(
  activeIndex: number,
  count: number,
  totalWidth: number,
  barWidth: number,
  reducedMotion: boolean,
) {
  const translateX = useRef(new Animated.Value(0)).current;
  const initialized = useRef(false);
  useEffect(() => {
    if (totalWidth <= 0 || count <= 0) return;
    const slot = totalWidth / count;
    const target = activeIndex * slot + (slot - barWidth) / 2;
    if (!initialized.current || reducedMotion) {
      initialized.current = true;
      translateX.setValue(target);
      return;
    }
    Animated.spring(translateX, { toValue: target, tension: 260, friction: 28, useNativeDriver: true }).start();
  }, [activeIndex, count, totalWidth, barWidth, reducedMotion, translateX]);
  return translateX;
}

const TAB_LABEL_KEYS: Record<TabId, TranslationKey> = {
  style: 'tab.style',
  edit: 'tab.edit',
  library: 'tab.library',
};

/** 하단 탭 바. 샤넬 감성의 슬라이딩 2px 상단 인디케이터 바. */
export function TabBar(props: { active: TabId; onSelect: (tab: TabId) => void }) {
  const palette = usePalette();
  const { t } = useLocale();
  const reducedMotion = useReducedMotion();
  const [barWidth, setBarWidth] = useState(0);
  const activeIdx = Math.max(0, TABS.findIndex((tab) => tab.id === props.active));
  const ruleWidth = barWidth > 0 ? barWidth / TABS.length : 0;
  const slideX = useSlidingPosition(activeIdx, TABS.length, barWidth, ruleWidth, reducedMotion);
  return (
    <View
      accessibilityRole="tablist"
      onLayout={(e) => setBarWidth(e.nativeEvent.layout.width)}
      style={[styles.tabBar, { backgroundColor: palette.surface, borderTopColor: palette.border }]}
    >
      {ruleWidth > 0 && (
        <Animated.View
          pointerEvents="none"
          style={[styles.tabSlideRule, { width: ruleWidth, backgroundColor: palette.accent, transform: [{ translateX: slideX }] }]}
        />
      )}
      {TABS.map((tab, index) => {
        const selected = tab.id === props.active;
        const label = t(TAB_LABEL_KEYS[tab.id]);
        return (
          <SpringPressable
            key={tab.id}
            scaleTo={0.95}
            containerStyle={[
              styles.tabWrap,
              index > 0 && { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: palette.border },
            ]}
            accessible
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ selected }}
            onPress={() => props.onSelect(tab.id)}
            style={styles.tabItem}
          >
            <Icon name={tabIcons[tab.id]} color={selected ? palette.text : palette.textSecondary} bold={selected} />
            <Text style={[styles.tabLabel, { color: selected ? palette.text : palette.textSecondary }, selected && styles.tabLabelSelected]}>
              {label}
            </Text>
          </SpringPressable>
        );
      })}
    </View>
  );
}

const tabIcons = { style: 'sparkles', edit: 'sliders-horizontal', library: 'squares-four' } as const;

export type ButtonKind = 'primary' | 'secondary' | 'text';

export function Button(props: {
  label: string;
  onPress: () => void;
  kind?: ButtonKind;
  disabled?: boolean;
  selected?: boolean;
  compact?: boolean;
  containerStyle?: StyleProp<ViewStyle>;
  accessibilityHint?: string;
  icon?: IconName;
}) {
  const palette = usePalette();
  const kind = props.kind ?? 'secondary';
  const isPrimary = kind === 'primary';
  const background = isPrimary ? palette.accent : kind === 'secondary' ? palette.surface : 'transparent';
  const color = isPrimary ? palette.onAccent : palette.text;
  return (
    <SpringPressable
      scaleTo={0.985}
      containerStyle={props.containerStyle}
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityHint={props.accessibilityHint}
      accessibilityState={{ disabled: props.disabled === true, ...(props.selected === undefined ? {} : { selected: props.selected }) }}
      disabled={props.disabled}
      onPress={props.onPress}
      style={[styles.button, props.compact && styles.buttonCompact, {
        backgroundColor: background,
        borderColor: palette.controlBorder,
        borderWidth: kind === 'secondary' ? 1 : 0,
        opacity: props.disabled ? 0.42 : 1,
      }]}
    >
      {props.icon && <Icon name={props.icon} color={color} size={19} />}
      <Text style={[styles.buttonLabel, { color }]}>{props.label}</Text>
    </SpringPressable>
  );
}

/** 같은 화면의 값 전환. 둥근 알약 캡슐 세그먼트. */
export function SegmentedControl<Value extends string>(props: {
  options: ReadonlyArray<{ value: Value; label: string }>;
  value: Value;
  onChange: (value: Value) => void;
}) {
  const palette = usePalette();
  const reducedMotion = useReducedMotion();
  const tight = useTightLayout();
  const singleRow = !tight || props.options.length <= 2;
  const [rowWidth, setRowWidth] = useState(0);
  const activeIdx = Math.max(0, props.options.findIndex((o) => o.value === props.value));
  const innerWidth = Math.max(0, rowWidth - 8);
  const segWidth = singleRow && innerWidth > 0 ? innerWidth / props.options.length : 0;
  const slideX = useSlidingPosition(activeIdx, props.options.length, singleRow ? innerWidth : 0, segWidth, reducedMotion);
  return (
    <View
      onLayout={(e) => setRowWidth(e.nativeEvent.layout.width)}
      style={[styles.segments, { backgroundColor: palette.surfaceStrong, borderColor: palette.border }]}
    >
      {singleRow && segWidth > 0 && (
        <Animated.View
          pointerEvents="none"
          style={[styles.segSlidePill, { width: segWidth, backgroundColor: palette.surface, borderColor: palette.border, transform: [{ translateX: slideX }] }]}
        />
      )}
      {props.options.map((option) => {
        const selected = option.value === props.value;
        return (
          <SpringPressable
            key={option.value}
            scaleTo={0.97}
            containerStyle={[styles.segmentWrap, !singleRow && styles.segmentPair]}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            onPress={() => props.onChange(option.value)}
            style={[
              styles.segment,
              !singleRow && selected && { backgroundColor: palette.surface, borderRadius: radius.pill },
            ]}
          >
            <Text style={[styles.segmentLabel, { color: selected ? palette.text : palette.textSecondary }, selected && styles.tabLabelSelected]}>
              {option.label}
            </Text>
          </SpringPressable>
        );
      })}
    </View>
  );
}

/** 빈 상태. 이유 한 줄과 다음 동작을 함께 둔다. */
export function EmptyState(props: { message: string; action?: ReactNode; icon?: IconName }) {
  const palette = usePalette();
  return (
    <View style={styles.empty}>
      <View style={[styles.emptyIcon, { borderColor: palette.border, backgroundColor: palette.surfaceTint }]}>
        <Icon name={props.icon ?? 'image-square'} color={palette.text} size={28} />
      </View>
      <Text style={[styles.body16, { color: palette.textSecondary, textAlign: 'center' }]}>{props.message}</Text>
      {props.action}
    </View>
  );
}

/** 오류·안내 배너. 좌측 정갈한 누아르·플래티넘 라인으로 구분한다. */
export function Banner(props: { message: string; tone: 'info' | 'error' }) {
  const palette = usePalette();
  const isError = props.tone === 'error';
  return (
    <View
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={[styles.banner, {
        backgroundColor: palette.surfaceStrong,
        borderColor: isError ? palette.danger : palette.border,
      }]}
    >
      <View style={styles.bannerIcon}>
        <Icon name={isError ? 'warning-circle' : 'info'} color={isError ? palette.danger : palette.textSecondary} size={19} />
      </View>
      <Text style={[styles.body16, { color: palette.text }]}>{props.message}</Text>
    </View>
  );
}

/** 3열 정사각 그리드. 열 수는 화면이 아니라 담는 영역의 폭으로 정한다. */
export function PhotoGrid(props: {
  items: ReadonlyArray<{ id: string; path: string; label: string }>;
  onPress: (id: string) => void;
  showLabels?: boolean;
}) {
  const palette = usePalette();
  const [width, setWidth] = useState(0);
  const columns = 3;
  const gap = space.xs;
  const cell = width > 0 ? Math.floor((width - gap * (columns - 1)) / columns) : 0;
  return (
    <View style={styles.grid} onLayout={(event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)}>
      {props.items.map((item) => (
        <SpringPressable
          key={item.id}
          scaleTo={0.97}
          accessibilityRole="button"
          accessibilityLabel={item.label}
          onPress={() => props.onPress(item.id)}
          style={[styles.photoCell, { width: cell, backgroundColor: palette.surfaceStrong, borderColor: palette.border }]}
        >
          <Image source={{ uri: toImageUri(item.path) }} resizeMode="cover" style={{ width: cell, height: cell }} accessibilityIgnoresInvertColors />
          {props.showLabels && <Text style={[styles.photoLabel, { color: palette.text }]}>{item.label}</Text>}
        </SpringPressable>
      ))}
    </View>
  );
}

export function SectionTitle(props: { children: string; eyebrow?: string }) {
  const palette = usePalette();
  return (
    <View style={styles.sectionTitleWrap}>
      {props.eyebrow ? (
        <Text style={[styles.sectionEyebrow, { color: palette.textSecondary }]}>{props.eyebrow}</Text>
      ) : null}
      <Text accessibilityRole="header" style={[styles.sectionTitle, { color: palette.text }]}>
        {props.children}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  contentWidth: { width: '100%', alignSelf: 'center' },
  header: {
    flexDirection: 'row', alignItems: 'center', minHeight: touchMin + space.md + 4,
    paddingHorizontal: space.md, paddingVertical: space.sm, borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerSide: { width: touchMin, alignItems: 'flex-start', justifyContent: 'center' },
  headerLeading: { width: 'auto' },
  headerEnd: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: space.xs },
  headerTitleWrap: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm, paddingHorizontal: space.xs },
  leadingTitleWrap: { justifyContent: 'flex-start', paddingHorizontal: space.xs },
  leadingTitleFlush: { paddingLeft: space.sm, paddingRight: space.xs },
  brandRule: { width: 1, height: 16 },
  headerTitleText: {
    fontSize: fontSize.title, lineHeight: Math.round(fontSize.title * 1.3),
    fontWeight: '600', letterSpacing: 1.0, flexShrink: 1, includeFontPadding: false,
  },
  headerTitleCentered: { paddingLeft: 1.0 },
  body: { paddingTop: space.lg, paddingBottom: space.xl + space.md, gap: space.lg },
  footer: { paddingTop: space.md, paddingBottom: space.lg, borderTopWidth: StyleSheet.hairlineWidth, gap: space.sm },
  actions: { gap: space.sm },
  tabBar: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth },
  tabSlideRule: { position: 'absolute', top: 0, left: 0, width: 28, height: 2 },
  tabWrap: { flex: 1, minWidth: touchMin },
  tabItem: {
    minHeight: touchMin + space.md, alignItems: 'center', justifyContent: 'center',
    gap: space.xs, paddingBottom: space.md, paddingTop: space.sm + 2,
  },
  tabLabel: {
    fontSize: fontSize.caption, lineHeight: Math.round(fontSize.caption * 1.25),
    textAlign: 'center', letterSpacing: 0.3, includeFontPadding: false,
  },
  tabLabelSelected: { fontWeight: '600' },
  button: {
    minHeight: touchMin + 6, borderRadius: radius.pill, paddingHorizontal: space.xl, paddingVertical: space.sm,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm, overflow: 'hidden',
  },
  buttonCompact: { minHeight: touchMin, paddingHorizontal: space.md, paddingVertical: space.xs },
  buttonLabel: {
    flexShrink: 1, fontSize: fontSize.body, lineHeight: Math.round(fontSize.body * 1.3),
    fontWeight: '600', textAlign: 'center', letterSpacing: 0.2, includeFontPadding: false,
  },
  segments: {
    flexDirection: 'row', flexWrap: 'wrap', padding: 4, borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden',
  },
  segSlidePill: {
    position: 'absolute', top: 4, bottom: 4, left: 4,
    borderRadius: radius.pill, borderWidth: StyleSheet.hairlineWidth,
  },
  segmentWrap: { flex: 1, minWidth: touchMin },
  segment: {
    minHeight: touchMin, alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: space.sm, paddingVertical: space.xs,
  },
  segmentLabel: {
    fontSize: fontSize.caption, lineHeight: Math.round(fontSize.caption * 1.3),
    textAlign: 'center', letterSpacing: 0.1, includeFontPadding: false,
  },
  segmentPair: { flexBasis: '46%' },
  empty: { paddingVertical: space.xl * 2, gap: space.lg, alignItems: 'center' },
  emptyIcon: {
    width: touchMin + space.xl, height: touchMin + space.xl, borderRadius: (touchMin + space.xl) / 2,
    borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center',
  },
  body16: {
    fontSize: fontSize.body, lineHeight: Math.round(fontSize.body * 1.45),
    flexShrink: 1, includeFontPadding: false,
  },
  banner: {
    borderRadius: radius.lg, paddingVertical: space.md, paddingHorizontal: space.lg,
    borderWidth: 1,
    flexDirection: 'row', alignItems: 'flex-start', gap: space.sm,
  },
  bannerIcon: { marginTop: 2 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
  sectionTitleWrap: { gap: 3 },
  sectionEyebrow: { fontSize: 11, lineHeight: 15, fontWeight: '600', letterSpacing: 1.8, includeFontPadding: false },
  sectionTitle: {
    fontSize: fontSize.title, lineHeight: Math.round(fontSize.title * 1.3),
    fontWeight: '600', letterSpacing: -0.3, includeFontPadding: false,
  },
  pressed: { opacity: 0.68 },
  photoCell: { overflow: 'hidden', borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth },
  photoLabel: {
    fontSize: fontSize.caption, lineHeight: Math.round(fontSize.caption * 1.3),
    textAlign: 'center', padding: space.xs, includeFontPadding: false,
  },
});

export const shellStyles = styles;
