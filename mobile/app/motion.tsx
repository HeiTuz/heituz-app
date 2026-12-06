import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo, Animated, Easing, Pressable, StyleSheet, Text, View,
  type ImageProps, type PressableProps, type StyleProp, type ViewStyle,
} from 'react-native';
import { useLocale } from './i18n';
import { fontSize, radius, space, usePalette } from './theme';
import { MinimalProgressOrb } from './visuals';

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => { if (mounted) setReduced(enabled); })
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    return () => {
      mounted = false;
      sub.remove();
    };
  }, []);
  return reduced;
}

type SpringPressableProps = Omit<PressableProps, 'style' | 'children'> & {
  style?: StyleProp<ViewStyle>;
  containerStyle?: StyleProp<ViewStyle>;
  scaleTo?: number;
  children?: ReactNode;
};

export function SpringPressable({
  style, containerStyle, scaleTo = 0.985, disabled, onPressIn, onPressOut, children, ...rest
}: SpringPressableProps) {
  const reducedMotion = useReducedMotion();
  const scale = useRef(new Animated.Value(1)).current;
  const handlePressIn: NonNullable<PressableProps['onPressIn']> = (event) => {
    if (!disabled && !reducedMotion) {
      Animated.timing(scale, { toValue: scaleTo, duration: 90, easing: Easing.out(Easing.quad), useNativeDriver: true }).start();
    }
    onPressIn?.(event);
  };
  const handlePressOut: NonNullable<PressableProps['onPressOut']> = (event) => {
    if (!reducedMotion) {
      Animated.spring(scale, { toValue: 1, tension: 320, friction: 30, useNativeDriver: true }).start();
    }
    onPressOut?.(event);
  };
  return (
    <Animated.View style={[containerStyle, !reducedMotion && { transform: [{ scale }] }]}>
      <Pressable
        {...rest}
        disabled={disabled}
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
        style={({ pressed }) => [style, pressed && !disabled && styles.pressedSoft]}
      >
        {children}
      </Pressable>
    </Animated.View>
  );
}

export function ScreenReveal({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={style}>{children}</View>;
}

export function StaggerItem({
  children, style,
}: { index: number; delayStep?: number; maxIndex?: number; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={style}>{children}</View>;
}

function isLocalImageSource(source: ImageProps['source']): boolean {
  if (!source || typeof source !== 'object' || !('uri' in source)) return false;
  const uri = source.uri;
  return typeof uri === 'string' && (uri.startsWith('file://') || uri.startsWith('data:'));
}

export function FadeImage({ style, source, onLoad, onLoadEnd, onError, ...rest }: ImageProps) {
  const reducedMotion = useReducedMotion();
  const immediate = isLocalImageSource(source) || reducedMotion;
  const opacity = useRef(new Animated.Value(immediate ? 1 : 0)).current;
  const revealed = useRef(immediate);
  useEffect(() => {
    if (!immediate) return;
    revealed.current = true;
    opacity.setValue(1);
  }, [immediate, opacity]);
  const reveal = (duration: number) => {
    if (revealed.current) return;
    revealed.current = true;
    if (duration <= 0 || reducedMotion) { opacity.setValue(1); return; }
    Animated.timing(opacity, { toValue: 1, duration, easing: Easing.out(Easing.quad), useNativeDriver: true }).start();
  };
  const handleLoad: NonNullable<ImageProps['onLoad']> = (event) => { reveal(180); onLoad?.(event); };
  const handleLoadEnd: NonNullable<ImageProps['onLoadEnd']> = () => { reveal(180); onLoadEnd?.(); };
  const handleError: NonNullable<ImageProps['onError']> = (event) => { reveal(0); onError?.(event); };
  return (
    <Animated.Image
      {...rest}
      source={source}
      onLoad={handleLoad}
      onLoadEnd={handleLoadEnd}
      onError={handleError}
      style={[style, { opacity }]}
    />
  );
}

export function ArtworkReveal({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const reducedMotion = useReducedMotion();
  const opacity = useRef(new Animated.Value(reducedMotion ? 1 : 0)).current;
  const scale = useRef(new Animated.Value(reducedMotion ? 1 : 1.015)).current;
  useEffect(() => {
    if (reducedMotion) {
      opacity.setValue(1);
      scale.setValue(1);
      return;
    }
    const anim = Animated.parallel([
      Animated.timing(opacity, { toValue: 1, duration: 260, easing: Easing.out(Easing.cubic), useNativeDriver: true }),
      Animated.timing(scale, { toValue: 1, duration: 260, easing: Easing.out(Easing.cubic), useNativeDriver: true }),
    ]);
    anim.start();
    return () => anim.stop();
  }, [reducedMotion, opacity, scale]);
  if (reducedMotion) return <View style={style}>{children}</View>;
  return (
    <Animated.View style={[style, { opacity, transform: [{ scale }] }]}>
      {children}
    </Animated.View>
  );
}

export function CoutureSheen(props: { subtle?: boolean }) {
  void props.subtle;
  return null;
}

function useWave(duration: number, delayMs = 0, disabled = false) {
  const anim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (disabled) {
      anim.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.delay(delayMs),
        Animated.timing(anim, { toValue: 1, duration, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
        Animated.timing(anim, { toValue: 0, duration, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [anim, duration, delayMs, disabled]);
  return anim;
}

function HairlineProgressRail({ color, reducedMotion }: { color: string; reducedMotion: boolean }) {
  const anim = useRef(new Animated.Value(0)).current;
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (reducedMotion) {
      anim.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.timing(anim, { toValue: 1, duration: 1650, easing: Easing.inOut(Easing.cubic), useNativeDriver: true }),
    );
    loop.start();
    return () => loop.stop();
  }, [anim, reducedMotion]);
  if (reducedMotion) {
    return (
      <View pointerEvents="none" style={styles.railTrack}>
        <View style={[styles.railBarStatic, { backgroundColor: color }]} />
      </View>
    );
  }
  const endX = (width > 0 ? width : 320) + 110;
  const translateX = anim.interpolate({ inputRange: [0, 1], outputRange: [-110, endX] });
  return (
    <View pointerEvents="none" onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={styles.railTrack}>
      <Animated.View style={[styles.railBar, { backgroundColor: color, transform: [{ translateX }] }]} />
    </View>
  );
}

const IMAGE_STAGE_KEYS = ['motion.img1', 'motion.img2', 'motion.img3'] as const;
const VIDEO_STAGE_KEYS = ['motion.vid1', 'motion.vid2', 'motion.vid3'] as const;

function CrossfadeStageText({ text, reducedMotion }: { text: string; reducedMotion: boolean }) {
  const [shown, setShown] = useState(text);
  const opacity = useRef(new Animated.Value(1)).current;
  const shift = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reducedMotion) { setShown(text); opacity.setValue(1); shift.setValue(0); return; }
    if (text === shown) return;
    Animated.timing(opacity, { toValue: 0, duration: 180, easing: Easing.in(Easing.quad), useNativeDriver: true }).start(() => {
      setShown(text);
      shift.setValue(5);
      Animated.parallel([
        Animated.timing(opacity, { toValue: 1, duration: 240, easing: Easing.out(Easing.cubic), useNativeDriver: true }),
        Animated.timing(shift, { toValue: 0, duration: 240, easing: Easing.out(Easing.cubic), useNativeDriver: true }),
      ]).start();
    });
  }, [text, shown, reducedMotion, opacity, shift]);
  if (reducedMotion) return <Text style={styles.atelierTitle}>{text}</Text>;
  return (
    <Animated.Text style={[styles.atelierTitle, { opacity, transform: [{ translateY: shift }] }]}>
      {shown}
    </Animated.Text>
  );
}

function useCyclingStage<T extends string>(active: boolean, stages: readonly T[]): T {
  const [index, setIndex] = useState(0);
  useEffect(() => {
    if (!active) { setIndex(0); return; }
    const id = setInterval(() => setIndex((prev) => (prev + 1) % stages.length), 3400);
    return () => clearInterval(id);
  }, [active, stages.length]);
  return stages[index] ?? stages[0];
}

export function AtelierCanvasEffect({
  mode, active, title, subtitle,
}: { mode: 'image' | 'video'; active: boolean; title?: string; subtitle?: string }) {
  const { t } = useLocale();
  const reducedMotion = useReducedMotion();
  const stageKey = useCyclingStage(active, mode === 'video' ? VIDEO_STAGE_KEYS : IMAGE_STAGE_KEYS);
  const stage = t(stageKey);
  if (!active) return null;
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLiveRegion="polite"
      accessibilityLabel={title ?? stage}
      style={styles.atelierVeil}
    >
      <MinimalProgressOrb size={54} />
      <Text style={styles.atelierEyebrow}>{mode === 'video' ? 'ATELIER · MOTION' : 'ATELIER · PORTRAIT'}</Text>
      <CrossfadeStageText text={title ?? stage} reducedMotion={reducedMotion} />
      {subtitle ? <Text style={styles.atelierSubtitle}>{subtitle}</Text> : null}
      <HairlineProgressRail color="rgba(255,255,255,0.85)" reducedMotion={reducedMotion} />
    </View>
  );
}

export function ThinkingOrb({
  title, subtitle, compact = false,
}: { title?: string; subtitle?: string; compact?: boolean }) {
  const palette = usePalette();
  const { t } = useLocale();
  const reducedMotion = useReducedMotion();
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLiveRegion="polite"
      accessibilityLabel={title ?? t('motion.preparing')}
      style={[
        compact ? styles.thinkingCompact : styles.thinkingHero,
        { backgroundColor: palette.surfaceStrong, borderColor: palette.border },
      ]}
    >
      <MinimalProgressOrb size={compact ? 32 : 52} />
      {(title || subtitle) ? (
        <View style={compact ? styles.thinkingCopyCompact : styles.thinkingCopyHero}>
          {title ? <Text style={[styles.thinkingTitle, { color: palette.text, textAlign: compact ? 'left' : 'center' }]}>{title}</Text> : null}
          {subtitle ? <Text style={[styles.thinkingSubtitle, { color: palette.textSecondary, textAlign: compact ? 'left' : 'center' }]}>{subtitle}</Text> : null}
        </View>
      ) : null}
      <HairlineProgressRail color={palette.accentGold} reducedMotion={reducedMotion} />
    </View>
  );
}

export function ShimmerBlock({ style }: { style?: StyleProp<ViewStyle> }) {
  const palette = usePalette();
  const reducedMotion = useReducedMotion();
  const pulse = useWave(900, 0, reducedMotion);
  const opacity = reducedMotion ? 0.65 : pulse.interpolate({ inputRange: [0, 1], outputRange: [0.5, 0.82] });
  return <Animated.View style={[styles.shimmer, { backgroundColor: palette.surfaceStrong, opacity }, style]} />;
}

const styles = StyleSheet.create({
  pressedSoft: { opacity: 0.86 },
  ringBox: { alignItems: 'center', justifyContent: 'center' },
  ringLine: { position: 'absolute', borderWidth: 1 },
  railTrack: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 1.5, overflow: 'hidden' },
  railBar: { width: 110, height: 1.5 },
  railBarStatic: { width: '100%', height: 1.5, opacity: 0.72 },
  vfBox: { position: 'absolute', top: 14, right: 14, bottom: 14, left: 14 },
  vfCorner: { position: 'absolute', width: 12, height: 12, borderColor: 'rgba(255, 255, 255, 0.72)' },
  vfTL: { top: 0, left: 0, borderTopWidth: 1, borderLeftWidth: 1 },
  vfTR: { top: 0, right: 0, borderTopWidth: 1, borderRightWidth: 1 },
  vfBL: { bottom: 0, left: 0, borderBottomWidth: 1, borderLeftWidth: 1 },
  vfBR: { bottom: 0, right: 0, borderBottomWidth: 1, borderRightWidth: 1 },
  atelierVeil: {
    position: 'absolute', top: 0, right: 0, bottom: 0, left: 0,
    backgroundColor: 'rgba(9, 9, 9, 0.62)',
    alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: space.lg, gap: space.xs, overflow: 'hidden',
  },
  scanBand: { position: 'absolute', left: 0, right: 0, alignItems: 'stretch' },
  scanTrail: { height: 28, backgroundColor: 'rgba(255, 255, 255, 0.08)' },
  scanLine: { height: 1.5, backgroundColor: 'rgba(255, 255, 255, 0.72)' },
  atelierEyebrow: {
    color: 'rgba(255, 255, 255, 0.66)', fontSize: 11, lineHeight: 15,
    fontWeight: '600', letterSpacing: 2.4, paddingLeft: 2.4, marginTop: space.xs, includeFontPadding: false,
  },
  atelierTitle: {
    color: '#FFFFFF', fontSize: fontSize.body, lineHeight: Math.round(fontSize.body * 1.35),
    fontWeight: '600', letterSpacing: -0.2, textAlign: 'center', includeFontPadding: false,
  },
  atelierSubtitle: {
    color: 'rgba(255, 255, 255, 0.78)', fontSize: fontSize.caption, lineHeight: Math.round(fontSize.caption * 1.4),
    textAlign: 'center', includeFontPadding: false,
  },
  thinkingCompact: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    paddingVertical: space.md, paddingHorizontal: space.lg,
    borderRadius: radius.card, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden',
  },
  thinkingHero: {
    alignItems: 'center', justifyContent: 'center', gap: space.md,
    paddingVertical: space.xl, paddingHorizontal: space.lg,
    borderRadius: radius.card, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden',
  },
  thinkingCopyCompact: { flex: 1, gap: 2 },
  thinkingCopyHero: { alignItems: 'center', gap: space.xs },
  thinkingTitle: {
    fontSize: fontSize.body, lineHeight: Math.round(fontSize.body * 1.35),
    fontWeight: '600', letterSpacing: -0.2, includeFontPadding: false,
  },
  thinkingSubtitle: { fontSize: fontSize.caption, lineHeight: Math.round(fontSize.caption * 1.45), includeFontPadding: false },
  shimmer: { borderRadius: radius.card },
});
