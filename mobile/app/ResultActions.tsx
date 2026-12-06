import { useRef, useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import { useAppDialog } from './AppDialog';
import { useLocale, type LocaleContextValue } from './i18n';
import { IconButton } from './icons';
import { space, usePalette } from './theme';

export function useResultActions(props: {
  path: string;
  onAlbum: (path: string) => Promise<boolean>;
  onShare: (path: string) => Promise<boolean>;
}) {
  const dialog = useAppDialog();
  const { t } = useLocale();
  const saving = useRef(false);
  const sharing = useRef(false);
  const [busy, setBusy] = useState(false);
  const [shareBusy, setShareBusy] = useState(false);
  const save = async () => {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    try { await addToAlbum(props.onAlbum, props.path, dialog, t); }
    finally { saving.current = false; setBusy(false); }
  };
  const share = async () => {
    if (sharing.current) return;
    sharing.current = true;
    setShareBusy(true);
    try { await props.onShare(props.path); }
    catch { dialog({ title: t('result.shareFailed') }); }
    finally { sharing.current = false; setShareBusy(false); }
  };
  return { busy, shareBusy, save, share };
}

export function ResultActions(props: {
  actions: ReturnType<typeof useResultActions>; video?: ReturnType<typeof useResultActions>; trial?: boolean; onReport?: () => void;
}) {
  const palette = usePalette();
  const { t } = useLocale();
  const { busy, shareBusy, save, share } = props.actions;
  return (
    <View style={styles.resultActions}>
      <IconButton label={t('result.savePhoto')} name="download-simple" kind="secondary" disabled={busy} onPress={() => void save()} />
      <IconButton label={t('result.sharePhoto')} name="arrow-up" kind="secondary" disabled={shareBusy}
        onPress={() => void share()} />
      {props.video && <View style={[styles.divider, { backgroundColor: palette.border }]} />}
      {props.video && <IconButton label={t('result.saveVideo')} name="download-simple" kind="secondary" disabled={props.video.busy}
        onPress={() => void props.video?.save()} />}
      {props.video && <IconButton label={t('result.shareVideo')} name="arrow-up" kind="secondary" disabled={props.video.shareBusy}
        onPress={() => void props.video?.share()} />}
      {props.trial && props.onReport && <IconButton label={t('result.report')} name="flag" kind="secondary" onPress={props.onReport} />}
    </View>
  );
}

async function addToAlbum(
  save: (path: string) => Promise<boolean>,
  path: string,
  dialog: ReturnType<typeof useAppDialog>,
  t: LocaleContextValue['t'],
) {
  try {
    if (await save(path)) return dialog({ title: t('result.savedToAlbum') });
  } catch (error) {
    if (error instanceof Error && error.message.includes('HEITUZ_PHOTOS_ADD_DENIED')) {
      return dialog({
        title: t('result.albumPermTitle'),
        message: t('result.albumPermMsg'),
        actions: [
          { label: t('result.openSettings'), kind: 'primary', onPress: () => { void Linking.openSettings().catch(() => dialog({ title: t('result.albumPermMsg') })); } },
          { label: t('common.close') },
        ],
      });
    }
  }
  dialog({ title: t('result.saveFailedTitle'), message: t('result.saveFailedMsg') });
}

const styles = StyleSheet.create({
  resultActions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm },
  divider: { width: StyleSheet.hairlineWidth, height: 22 },
});
