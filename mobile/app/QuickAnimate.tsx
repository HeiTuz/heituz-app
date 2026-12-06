import { useEffect, useState } from 'react';
import { AccessibilityInfo, Animated, AppState, Easing, StyleSheet, Text, View } from 'react-native';
import type { ViewProps } from 'react-native';

import { useLocale } from './i18n';
import { isRemoteCloud } from './localCloud';
import { ArtworkReveal } from './motion';
import { QuickAnimatePanel, type QuickControl } from './QuickAnimatePanel';
import { Button, shellStyles } from './shell';
import { fontSize, usePalette } from './theme';

function useReduceMotion() {
  const [reduceMotion, setReduceMotion] = useState<boolean | null>(null);
  useEffect(() => {
    let receivedUpdate = false;
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', (enabled) => {
      receivedUpdate = true;
      setReduceMotion(enabled);
    });
    void AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
      if (!receivedUpdate) setReduceMotion(enabled);
    }).catch(() => {
      if (!receivedUpdate) setReduceMotion(true);
    });
    return () => {
      receivedUpdate = true;
      subscription.remove();
    };
  }, []);
  return reduceMotion;
}

export type QuickAnimateProps = { uri: string; visible: boolean; frameStyle: ViewProps['style']; quick?: QuickControl };

export function QuickAnimate(props: QuickAnimateProps) {
  return props.quick
    ? <QuickAnimatePanel uri={props.uri} visible={props.visible} frameStyle={props.frameStyle} quick={props.quick} />
    : <QuickAnimatePreview uri={props.uri} visible={props.visible} frameStyle={props.frameStyle} />;
}

/** 서버에 연결하지 않을 때의 무료 확대·축소 미리보기. 실제 영상이 아니다. */
function QuickAnimatePreview({ uri, frameStyle, visible }: { uri: string; visible: boolean; frameStyle: ViewProps['style'] }) {
  const palette = usePalette();
  const { t } = useLocale();
  const reduceMotion = useReduceMotion();
  const [playing, setPlaying] = useState(false);
  const [progress] = useState(() => new Animated.Value(0));
  const canPlay = visible && reduceMotion === false;

  useEffect(() => {
    if (!canPlay) setPlaying(false);
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') setPlaying(false);
    });
    return () => subscription.remove();
  }, [canPlay]);

  useEffect(() => {
    if (!playing || !canPlay) return;
    const animation = Animated.loop(Animated.timing(progress, {
      toValue: 1, duration: 2800, easing: Easing.inOut(Easing.ease), useNativeDriver: true, isInteraction: false,
    }));
    animation.start();
    return () => {
      animation.stop();
      progress.setValue(0);
    };
  }, [canPlay, playing, progress]);

  const scale = progress.interpolate({ inputRange: [0, 0.5, 1], outputRange: [1, 1.08, 1] });
  const label = playing && canPlay ? t('quick.stopPreview') : t('quick.playPreview');
  return <>
    <ArtworkReveal>
      <View style={[frameStyle, styles.frameClip]}>
        <Animated.Image source={{ uri }} resizeMode="contain"
          style={[shellStyles.fill, { transform: [{ scale }] }]}
          accessible accessibilityRole="image" accessibilityLabel={t('result.editedTitle')} accessibilityIgnoresInvertColors />
      </View>
    </ArtworkReveal>
    <Button label={label} disabled={!canPlay} onPress={() => setPlaying((previous) => !previous)}
      accessibilityHint={t('quick.spec')} />
    {!isRemoteCloud && (
      <Text style={[styles.hint, { color: palette.textSecondary }]}>
        {t('quick.spec')}
      </Text>
    )}
  </>;
}

const styles = StyleSheet.create({
  frameClip: { overflow: 'hidden' },
  hint: {
    fontSize: fontSize.caption, lineHeight: Math.round(fontSize.caption * 1.4),
    flexShrink: 1, includeFontPadding: false,
  },
});
