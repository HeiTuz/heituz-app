import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Animated, Easing, Image, PanResponder, Pressable, StyleSheet, Text, View, useWindowDimensions,
  type StyleProp, type ViewStyle,
} from 'react-native';
import { useReducedMotion } from './motion';
import { clampSplitRatio, shouldCommitSwipe, snapIndexFromRatio } from './swipeDeckMath';
import { cardShadow, fontSize, radius, space, touchMin, usePalette } from './theme';

export type DeckCardItem = {
  id: string;
  title: string;
  meta: string;
  rank: string;
  imageUri?: string;
};

/** 순백·다크 스튜디오 서피스 + 1px 헤어라인 카드. */
export function StudioCard({ children, style, strong = false }: {
  children: ReactNode; style?: StyleProp<ViewStyle>; strong?: boolean;
}) {
  const palette = usePalette();
  return (
    <View style={[styles.studioCard, {
      backgroundColor: strong ? palette.surfaceStrong : palette.surface,
      borderColor: palette.border,
    }, style]}>
      {children}
    </View>
  );
}

/** 절제된 모노크롬 스튜디오 진행 링. 동작 줄이기 설정을 따른다. */
export function MinimalProgressOrb({ size = 48 }: { size?: number }) {
  const palette = usePalette();
  const reducedMotion = useReducedMotion();
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reducedMotion) { pulse.setValue(0.5); return; }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 1500, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0, duration: 1500, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse, reducedMotion]);
  const scale = reducedMotion ? 1 : pulse.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1.08] });
  const opacity = reducedMotion ? 0.55 : pulse.interpolate({ inputRange: [0, 1], outputRange: [0.35, 0.9] });
  return (
    <View style={[styles.orbWrap, { width: size + 16, height: size + 16 }]} pointerEvents="none">
      <Animated.View style={[styles.orbRing, {
        width: size, height: size, borderRadius: size / 2,
        borderColor: palette.accent, opacity, transform: [{ scale }],
      }]} />
      <View style={[styles.orbDot, { backgroundColor: palette.accent }]} />
    </View>
  );
}

function DeckCardSurface({ item, style }: { item: DeckCardItem; style?: StyleProp<ViewStyle> }) {
  const palette = usePalette();
  return (
    <Animated.View style={[styles.deckCard, cardShadow(palette, 'glow'), {
      backgroundColor: palette.surfaceStrong, borderColor: palette.border,
    }, style]}>
      {item.imageUri ? (
        <Image source={{ uri: item.imageUri }} resizeMode="cover" style={StyleSheet.absoluteFill} accessibilityIgnoresInvertColors />
      ) : null}
    </Animated.View>
  );
}

function DeckFrontOverlay({ item, actionLabel, onSelect }: {
  item: DeckCardItem; actionLabel: string; onSelect: () => void;
}) {
  const palette = usePalette();
  return (
    <View style={styles.deckOverlayWrap} pointerEvents="box-none">
      <View style={[styles.deckRankPill, { backgroundColor: palette.glassOnPhoto }]}>
        <Text style={[styles.deckRankText, { color: palette.glassOnPhotoText }]}>{`${item.rank} · ${item.meta}`}</Text>
      </View>
      <View style={[styles.deckFooter, { backgroundColor: 'rgba(17, 17, 19, 0.72)' }]}>
        <View style={styles.deckFooterTop}>
          <Text numberOfLines={2} style={styles.deckTitle}>{item.title}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={actionLabel} onPress={onSelect}
            style={({ pressed }) => [styles.deckCta, pressed && styles.pressed]}>
            <Text style={styles.deckCtaText}>{actionLabel}</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

function DeckPagerBar({ index, total, onPrev, onNext }: {
  index: number; total: number; onPrev: () => void; onNext: () => void;
}) {
  const palette = usePalette();
  return (
    <View style={styles.deckPagerBar}>
      <Pressable accessibilityRole="button" accessibilityLabel="Previous" onPress={onPrev}
        style={({ pressed }) => [styles.deckNavBtn, { backgroundColor: palette.surface, borderColor: palette.border }, pressed && styles.pressed]}>
        <Text style={[styles.deckNavIcon, { color: palette.text }]}>‹</Text>
      </Pressable>
      <Text style={[styles.deckCounter, { color: palette.textSecondary }]}>{`${index + 1} / ${total}`}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Next" onPress={onNext}
        style={({ pressed }) => [styles.deckNavBtn, { backgroundColor: palette.surface, borderColor: palette.border }, pressed && styles.pressed]}>
        <Text style={[styles.deckNavIcon, { color: palette.text }]}>›</Text>
      </Pressable>
    </View>
  );
}

function useSwipeDeckResponder(
  cardWidth: number,
  reducedMotion: boolean,
  dragX: Animated.Value,
  onStep: (delta: -1 | 1) => void,
) {
  const locked = useRef(false);
  const stepRef = useRef(onStep);
  stepRef.current = onStep;
  const finish = (dir: -1 | 1) => {
    locked.current = true;
    const toValue = dir > 0 ? -cardWidth - 80 : cardWidth + 80;
    if (reducedMotion) {
      dragX.setValue(0); locked.current = false; stepRef.current(dir); return;
    }
    Animated.timing(dragX, { toValue, duration: 190, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start(() => {
      dragX.setValue(0); locked.current = false; stepRef.current(dir);
    });
  };
  const pan = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => !locked.current && Math.abs(g.dx) > 8 && Math.abs(g.dx) > Math.abs(g.dy),
    onPanResponderTerminationRequest: () => false,
    onPanResponderMove: (_, g) => { dragX.setValue(g.dx); },
    onPanResponderRelease: (_, g) => {
      const dir = shouldCommitSwipe(g.dx, g.vx, cardWidth);
      if (dir !== 0) { finish(dir); return; }
      if (reducedMotion) { dragX.setValue(0); return; }
      Animated.spring(dragX, { toValue: 0, tension: 260, friction: 24, useNativeDriver: true }).start();
    },
    onPanResponderTerminate: () => {
      Animated.spring(dragX, { toValue: 0, tension: 260, friction: 24, useNativeDriver: true }).start();
    },
  }), [cardWidth, dragX, reducedMotion]);
  return { pan, finish };
}

/** Pin 4 스타일 계단식 스와이프 카드 덱. 실제 뒤 카드 2장을 겹쳐 보이고 1:1 드래그로 넘긴다. */
export function SwipeCardDeck({ items, actionLabel, onSelect, onStep }: {
  items: ReadonlyArray<DeckCardItem>;
  actionLabel: string;
  onSelect: (item: DeckCardItem) => void;
  onStep?: (index: number) => void;
}) {
  const reducedMotion = useReducedMotion();
  const { height: winHeight } = useWindowDimensions();
  const deckHeight = Math.min(410, Math.max(296, Math.round(winHeight * 0.48)));
  const deckWidth = Math.min(336, Math.round(deckHeight * 0.78));
  const [index, setIndex] = useState(0);
  const [width, setWidth] = useState(300);
  const dragX = useRef(new Animated.Value(0)).current;
  const count = items.length;
  const safeIdx = count > 0 ? index % count : 0;
  const step = (delta: -1 | 1) => {
    if (count === 0) return;
    const next = (safeIdx + delta + count) % count;
    setIndex(next);
    onStep?.(next);
  };
  const { pan, finish } = useSwipeDeckResponder(width, reducedMotion, dragX, step);
  if (count === 0) return null;
  const current = items[safeIdx]!;
  const peek1 = count > 1 ? items[(safeIdx + 1) % count]! : undefined;
  const peek2 = count > 2 ? items[(safeIdx + 2) % count]! : undefined;
  const progress = dragX.interpolate({ inputRange: [-width, 0, width], outputRange: [1, 0, 1], extrapolate: 'clamp' });
  const rotate = dragX.interpolate({ inputRange: [-width, 0, width], outputRange: ['-7deg', '0deg', '7deg'], extrapolate: 'clamp' });
  const p1Scale = progress.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1] });
  const p1X = progress.interpolate({ inputRange: [0, 1], outputRange: [14, 0] });
  const p1Y = progress.interpolate({ inputRange: [0, 1], outputRange: [10, 0] });
  return (
    <View style={styles.deckStage} onLayout={(e) => setWidth(Math.max(200, e.nativeEvent.layout.width - 24))}>
      <View style={[styles.deckStackBox, { width: deckWidth + 24, height: deckHeight }]}>
        {peek2 && <DeckCardSurface item={peek2} style={[styles.deckLayered, { transform: [{ translateX: 26 }, { translateY: 20 }, { scale: 0.88 }], opacity: 0.72 }]} />}
        {peek1 && <DeckCardSurface item={peek1} style={[styles.deckLayered, { transform: [{ translateX: p1X }, { translateY: p1Y }, { scale: p1Scale }], opacity: 0.9 }]} />}
        <Animated.View {...pan.panHandlers} style={[styles.deckFrontWrap, { transform: [{ translateX: dragX }, { rotate }] }]}>
          <DeckCardSurface item={current} style={styles.deckFrontCard} />
          <DeckFrontOverlay item={current} actionLabel={actionLabel} onSelect={() => onSelect(current)} />
        </Animated.View>
      </View>
      <DeckPagerBar index={safeIdx} total={count} onPrev={() => finish(-1)} onNext={() => finish(1)} />
    </View>
  );
}

const RULER_TICKS = Array.from({ length: 25 }, (_, i) => i);

function RulerLabelRow<Value extends string>({ options, value, onChange }: {
  options: ReadonlyArray<{ value: Value; label: string }>; value: Value; onChange: (value: Value) => void;
}) {
  const palette = usePalette();
  return (
    <View style={styles.rulerLabels}>
      {options.map((opt) => {
        const selected = opt.value === value;
        return (
          <Pressable key={opt.value} accessibilityRole="button" accessibilityState={{ selected }}
            onPress={() => onChange(opt.value)} style={styles.rulerLabelBtn}>
            <Text numberOfLines={1} style={[styles.rulerLabel, {
              color: selected ? palette.text : palette.textSecondary,
              fontWeight: selected ? '600' : '400',
            }]}>{opt.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Pin 1·Pin 3 스타일 미세 눈금 수평 룰러 선택기. 드래그 스냅과 하단 탭 대안을 모두 지원한다. */
export function TickRulerPicker<Value extends string>({ options, value, onChange }: {
  options: ReadonlyArray<{ value: Value; label: string }>;
  value: Value;
  onChange: (value: Value) => void;
}) {
  const palette = usePalette();
  const [width, setWidth] = useState(240);
  const activeIdx = Math.max(0, options.findIndex((o) => o.value === value));
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const pickAt = (x: number) => {
    const idx = snapIndexFromRatio(x / Math.max(1, width), options.length);
    const next = options[idx];
    if (next) onChangeRef.current(next.value);
  };
  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 4 && Math.abs(g.dx) > Math.abs(g.dy),
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: (e) => pickAt(e.nativeEvent.locationX),
    onPanResponderMove: (e) => pickAt(e.nativeEvent.locationX),
    onPanResponderRelease: (e) => pickAt(e.nativeEvent.locationX),
  }), [options, width]);
  const innerW = Math.max(1, width - 28);
  const thumbLeft = 14 + (options.length > 1 ? innerW * (activeIdx / (options.length - 1)) : innerW / 2) - 10;
  return (
    <View style={styles.rulerWrap}>
      <View {...pan.panHandlers} onLayout={(e) => setWidth(Math.max(1, e.nativeEvent.layout.width))}
        accessible accessibilityRole="adjustable" accessibilityLabel={options[activeIdx]?.label}
        style={[styles.rulerTrack, { backgroundColor: palette.surface, borderColor: palette.border }]}>
        <View pointerEvents="none" style={styles.rulerTicks}>
          {RULER_TICKS.map((tick) => (
            <View key={tick} style={[styles.rulerTick, {
              height: tick % 6 === 0 ? 16 : 9,
              backgroundColor: tick % 6 === 0 ? palette.text : palette.controlBorder,
            }]} />
          ))}
        </View>
        <View pointerEvents="none" style={[styles.rulerThumb, {
          left: thumbLeft, backgroundColor: palette.accent, borderColor: palette.surface,
        }]} />
      </View>
      <RulerLabelRow options={options} value={value} onChange={onChange} />
    </View>
  );
}

/** 사진 전후 비교 스와이프 커튼. 좌우 드래그 또는 탭으로 원본과 선택 단계를 비교한다. */
export function BeforeAfterSwipe({ beforeUri, afterUri, beforeLabel, afterLabel }: {
  beforeUri: string; afterUri: string; beforeLabel: string; afterLabel: string;
}) {
  const palette = usePalette();
  const [ratio, setRatio] = useState(0.5);
  const [width, setWidth] = useState(240);
  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 4 && Math.abs(g.dx) > Math.abs(g.dy),
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: (e) => setRatio(clampSplitRatio(e.nativeEvent.locationX / Math.max(1, width))),
    onPanResponderMove: (e) => setRatio(clampSplitRatio(e.nativeEvent.locationX / Math.max(1, width))),
  }), [width]);
  const splitPx = Math.round(width * ratio);
  return (
    <View {...pan.panHandlers} onLayout={(e) => setWidth(Math.max(1, e.nativeEvent.layout.width))}
      style={[styles.compareBox, { backgroundColor: palette.surfaceStrong, borderColor: palette.border }]}>
      <Image source={{ uri: afterUri }} resizeMode="cover" style={StyleSheet.absoluteFill} accessibilityLabel={afterLabel} accessibilityIgnoresInvertColors />
      <View pointerEvents="none" style={[styles.compareBeforeClip, { width: splitPx }]}>
        <Image source={{ uri: beforeUri }} resizeMode="cover" style={{ width, height: '100%' }} accessibilityIgnoresInvertColors />
      </View>
      <View pointerEvents="none" style={[styles.compareLine, { left: splitPx - 1 }]}>
        <View style={[styles.compareHandle, { backgroundColor: palette.surface, borderColor: palette.border }]}>
          <Text style={[styles.compareArrows, { color: palette.text }]}>↔</Text>
        </View>
      </View>
      <View style={[styles.compareTag, styles.compareTagLeft, { backgroundColor: palette.glassOnPhoto }]}>
        <Text style={[styles.compareTagText, { color: palette.glassOnPhotoText }]}>{beforeLabel}</Text>
      </View>
      <View style={[styles.compareTag, styles.compareTagRight, { backgroundColor: palette.accent }]}>
        <Text style={[styles.compareTagText, { color: palette.onAccent }]}>{afterLabel}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  studioCard: { borderRadius: radius.card, borderWidth: StyleSheet.hairlineWidth, padding: space.md },
  orbWrap: { alignItems: 'center', justifyContent: 'center' },
  orbRing: { position: 'absolute', borderWidth: 1.5 },
  orbDot: { width: 8, height: 8, borderRadius: 4 },
  deckStage: { width: '100%', alignItems: 'center', paddingTop: 4, gap: space.md },
  deckStackBox: { maxWidth: '100%', paddingRight: 24 },
  deckLayered: { position: 'absolute', top: 0, left: 0, right: 24, bottom: 0 },
  deckFrontWrap: { flex: 1 },
  deckFrontCard: { flex: 1 },
  deckCard: { borderRadius: radius.page, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  deckOverlayWrap: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, justifyContent: 'space-between', padding: space.md },
  deckRankPill: { alignSelf: 'flex-start', borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 5 },
  deckRankText: { fontSize: 12, lineHeight: 16, fontWeight: '600', fontVariant: ['tabular-nums'], includeFontPadding: false },
  deckFooter: { borderRadius: radius.lg, padding: space.md },
  deckFooterTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  deckTitle: { flex: 1, color: '#FFFFFF', fontSize: fontSize.title, lineHeight: 23, fontWeight: '600', letterSpacing: -0.3, includeFontPadding: false },
  deckCta: { minHeight: touchMin, paddingHorizontal: space.lg, borderRadius: radius.pill, backgroundColor: '#FFFFFF', justifyContent: 'center' },
  deckCtaText: { color: '#111113', fontSize: fontSize.caption, fontWeight: '600', includeFontPadding: false },
  deckPagerBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.lg },
  deckNavBtn: { minWidth: touchMin, minHeight: touchMin, borderRadius: touchMin / 2, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center' },
  deckNavIcon: { fontSize: 22, lineHeight: 24, fontWeight: '400', includeFontPadding: false },
  deckCounter: { minWidth: 56, textAlign: 'center', fontSize: 13, fontWeight: '600', fontVariant: ['tabular-nums'], includeFontPadding: false },
  pressed: { opacity: 0.72 },
  rulerWrap: { gap: space.xs },
  rulerTrack: { height: 48, borderRadius: radius.md, borderWidth: StyleSheet.hairlineWidth, justifyContent: 'center', paddingHorizontal: 14, overflow: 'hidden' },
  rulerTicks: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  rulerTick: { width: 1.5, borderRadius: 1 },
  rulerThumb: { position: 'absolute', width: 20, height: 28, borderRadius: 10, borderWidth: 2 },
  rulerLabels: { flexDirection: 'row', justifyContent: 'space-between' },
  rulerLabelBtn: { minHeight: touchMin, flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 4 },
  rulerLabel: { fontSize: fontSize.caption, textAlign: 'center', includeFontPadding: false },
  compareBox: { width: 216, height: 264, alignSelf: 'center', borderRadius: radius.card, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  compareBeforeClip: { position: 'absolute', top: 0, left: 0, bottom: 0, overflow: 'hidden' },
  compareLine: { position: 'absolute', top: 0, bottom: 0, width: 2, backgroundColor: 'rgba(255,255,255,0.92)', justifyContent: 'center', alignItems: 'center' },
  compareHandle: { width: 34, height: 34, borderRadius: 17, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  compareArrows: { fontSize: 14, fontWeight: '600', includeFontPadding: false },
  compareTag: { position: 'absolute', bottom: space.sm, borderRadius: radius.pill, paddingHorizontal: space.sm, paddingVertical: 4 },
  compareTagLeft: { left: space.sm },
  compareTagRight: { right: space.sm },
  compareTagText: { fontSize: 12, fontWeight: '600', includeFontPadding: false },
});
