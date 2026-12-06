import { Image, Platform, requireNativeComponent, StyleSheet, Text, UIManager, View, type StyleProp, type ViewProps, type ViewStyle } from 'react-native';
import { useLocale } from './i18n';
import { shellStyles } from './shell';
import { fontSize, usePalette } from './theme';

const viewName = 'HeituzVideoView';
type VideoProps = ViewProps & { uri: string; muted: boolean };
type NativeVideo = ReturnType<typeof requireNativeComponent<VideoProps>>;
let registered: NativeVideo | null = null;

/** 네이티브 재생 뷰. 이 빌드에 없으면 null이라서 화면이 정지 사진과 안내로 대신한다. */
function nativeVideo(): NativeVideo | null {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') return null;
  if (registered) return registered;
  const manager = UIManager as typeof UIManager & { hasViewManagerConfig?: (name: string) => boolean };
  if (typeof manager.hasViewManagerConfig !== 'function' || !manager.hasViewManagerConfig(viewName)) return null;
  registered = requireNativeComponent<VideoProps>(viewName);
  return registered;
}

export function QuickVideo({ uri, stillUri, frameStyle }: { uri: string; stillUri: string; frameStyle: StyleProp<ViewStyle> }) {
  const palette = usePalette();
  const { t } = useLocale();
  const Native = nativeVideo();
  if (Native) {
    return <View style={frameStyle}>
      <Native uri={uri} muted style={shellStyles.fill} accessible accessibilityLabel={t('quick.badge')} />
    </View>;
  }
  return <>
    <View style={frameStyle}>
      <Image source={{ uri: stillUri }} resizeMode="contain" style={shellStyles.fill} accessibilityIgnoresInvertColors />
    </View>
    <Text style={[styles.caption, { color: palette.textSecondary }]}>{t('quick.noPlayer')}</Text>
  </>;
}

const styles = StyleSheet.create({
  caption: {
    fontSize: fontSize.caption, lineHeight: Math.round(fontSize.caption * 1.4),
    flexShrink: 1, includeFontPadding: false,
  },
});
