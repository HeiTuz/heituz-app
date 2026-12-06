import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, StyleSheet, View } from 'react-native';
import { File } from 'expo-file-system';
import { toImageUri } from './firstFlow';
import { useAppDialog } from './AppDialog';
import { useLocale } from './i18n';
import { IconButton } from './icons';
import { ArtworkReveal } from './motion';
import { Banner, Button, Screen } from './shell';
import { radius, usePalette } from './theme';

type Props = {
  path: string; onBack: () => void; onMissing: () => void; onStyle: () => void; onEdit: () => void;
  onShare: (path: string) => Promise<boolean>; onFaceSheet: () => Promise<string | null>;
};

function useFaceAction(onFaceSheet: () => Promise<string | null>, sharing: { current: boolean }) {
  const dialog = useAppDialog();
  const { t } = useLocale();
  const faceLock = useRef(false);
  const mounted = useRef(true);
  const [faceBusy, setFaceBusy] = useState(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const faceSheet = async () => {
    if (faceLock.current || sharing.current) return;
    faceLock.current = true;
    setFaceBusy(true);
    try {
      const message = await onFaceSheet();
      if (message && mounted.current) dialog({ title: message });
    } catch { if (mounted.current) dialog({ title: t('viewer.faceSheetFailed') }); }
    finally { faceLock.current = false; if (mounted.current) setFaceBusy(false); }
  };
  return { faceBusy, faceSheet, faceLock };
}

function useShareAction(path: string, onShare: (path: string) => Promise<boolean>, faceLock: { current: boolean }) {
  const dialog = useAppDialog();
  const { t } = useLocale();
  const sharing = useRef(false);
  const [shareBusy, setShareBusy] = useState(false);
  const share = async () => {
    if (sharing.current || faceLock.current) return;
    sharing.current = true;
    setShareBusy(true);
    try { await onShare(path); }
    catch { dialog({ title: t('result.shareFailed') }); }
    finally { sharing.current = false; setShareBusy(false); }
  };
  return { sharing, shareBusy, share };
}

export function LibraryPhotoViewer({ path, onBack, onMissing, onStyle, onEdit, onShare, onFaceSheet }: Props) {
  const palette = usePalette();
  const { t } = useLocale();
  const [attempt, retry] = useState(0);
  const [ratio, setRatio] = useState<number>();
  const [failed, setFailed] = useState(false);
  const faceLockRef = useRef(false);
  const { sharing, shareBusy, share } = useShareAction(path, onShare, faceLockRef);
  const { faceBusy, faceSheet, faceLock } = useFaceAction(onFaceSheet, sharing);
  faceLockRef.current = faceLock.current;
  const uri = toImageUri(path);
  const error = () => {
    if (uri.startsWith('file://') && !new File(uri).exists) return onMissing();
    setRatio(undefined);
    setFailed(true);
  };
  return <Screen title={t('viewer.title')} onBack={onBack}
    footer={<><Button label={t('viewer.applyStyle')} kind="primary" disabled={!ratio || faceBusy} icon="sparkles" onPress={onStyle} />
      <Button label={t('viewer.edit')} icon="sliders-horizontal" disabled={!ratio || faceBusy} onPress={onEdit} />
      <Button label={t('viewer.makeFaceSheet')} disabled={!ratio || faceBusy || shareBusy} onPress={() => void faceSheet()} /></>}>
    {failed ? <><Banner tone="error" message={t('viewer.loadFailed')} />
      <Button label={t('common.retry')} onPress={() => { setFailed(false); retry((n) => n + 1); }} /></>
      : <ArtworkReveal>
        <View style={[styles.frame, { backgroundColor: palette.surfaceStrong, borderColor: palette.border }]}>
          <Image key={attempt} accessibilityLabel={t('viewer.photoA11y')} source={{ uri }} resizeMode="contain"
            onLoad={({ nativeEvent: { source } }) => {
              if (source.width > 0 && source.height > 0) setRatio(source.width / source.height);
            }} onError={error}
            style={{ width: '100%', aspectRatio: ratio ?? 1 }} />
          {!ratio && (
            <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.spinnerOverlay]}>
              <ActivityIndicator accessibilityLabel={t('viewer.loadingA11y')} color={palette.textSecondary} />
            </View>
          )}
        </View>
      </ArtworkReveal>}
    <View style={styles.actionRow}>
      <IconButton label={t('common.share')} name="arrow-up" kind="secondary" disabled={!ratio || shareBusy || faceBusy}
        onPress={() => void share()} />
    </View>
  </Screen>;
}

const styles = StyleSheet.create({
  frame: { borderRadius: radius.card, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  spinnerOverlay: { alignItems: 'center', justifyContent: 'center' },
  actionRow: { flexDirection: 'row', justifyContent: 'center' },
});
