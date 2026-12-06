import { StyleSheet, Text } from 'react-native';
import { useAppDialog } from './AppDialog';
import { filesToDelete, isKeptAsSource } from './editStore';
import { findItem, showFaceCard, toImageUri, type FlowAction, type FlowState, type WorkItem } from './firstFlow';
import { useLocale, type LocaleContextValue } from './i18n';
import { IconButton } from './icons';
import { formatReceiptBanner } from './LocalStyleFlow';
import { isRemoteCloud } from './localCloud';
import { removeEditFiles } from './previewFiles';
import { QuickAnimate } from './QuickAnimate';
import { consumeMedia } from './quickAnimateLogic';
import { ResultActions, useResultActions } from './ResultActions';
import { Banner, Button, Screen } from './shell';
import { fontSize, radius, space, usePalette, useTightLayout } from './theme';
import { StudioCard } from './visuals';
import { withPhotoJpeg } from './trialOutput';
import type { useQuickAnimateJobs } from './useQuickAnimateJobs';

type Save = (path: string) => Promise<boolean>;
type Props = {
  state: FlowState; itemId: string; subscribed: boolean; dispatch: (action: FlowAction) => void;
  quick: ReturnType<typeof useQuickAnimateJobs>; available: number; signedIn: boolean;
  onReport?: () => void; onEdit: (item: WorkItem) => void; onStyle: (path: string) => void;
  onAlbum: Save; onShare: Save; onRegisterFace: () => void;
};

/** 다른 보정본이 원본으로 쓰는 파일은 남긴다(그 보정본을 지울 때 함께 지운다). */
function deleteItem(item: WorkItem, items: readonly WorkItem[], dispatch: (action: FlowAction) => void) {
  removeEditFiles(filesToDelete(item, items.filter((other) => other.id !== item.id)));
  dispatch({ type: 'deleteItem', itemId: item.id });
}

function confirmDeleteItem(
  dialog: ReturnType<typeof useAppDialog>,
  item: WorkItem,
  items: readonly WorkItem[],
  dispatch: (action: FlowAction) => void,
  t: LocaleContextValue['t'],
) {
  const removeItem = () => deleteItem(item, items, dispatch);
  const kept = isKeptAsSource(item, items.filter((other) => other.id !== item.id));
  dialog({
    title: t('result.deleteTitle'),
    message: t(kept ? 'result.deleteMsgSource' : 'result.deleteMsg'),
    actions: [{ label: t('common.delete'), onPress: removeItem }, { label: t('common.cancel'), kind: 'primary' }],
  });
}

function FaceInviteCard({ tight, onRegisterFace, onClose }: { tight: boolean; onRegisterFace: () => void; onClose: () => void }) {
  const palette = usePalette();
  const { t } = useLocale();
  return (
    <StudioCard strong style={[styles.faceInvite, tight && styles.wrap]}>
      <Text style={[styles.rowText, tight && styles.fullLine, { color: palette.text }]}>{t('result.faceInvite')}</Text>
      <Button compact label={t('result.registerNow')} kind="text" onPress={onRegisterFace} />
      <IconButton name="x" label={t('result.closeInvite')} onPress={onClose} />
    </StudioCard>
  );
}

function wrapMediaAction(generated: boolean, action: Save): Save {
  return (path) => consumeMedia(path, (next) => withPhotoJpeg(next, generated, action), action);
}

/** S3 결과 보기. 사진 파일(path)은 그대로 두고, 퀵 애니메이트 MP4는 videoPath로 따로 둔다. */
export function ResultScreen(props: Props) {
  const palette = usePalette();
  const tight = useTightLayout();
  const dialog = useAppDialog();
  const { locale, t, formatNum } = useLocale();
  const item = findItem(props.state.items, props.itemId);
  const generated = Boolean(item?.generated);
  const onAlbum = wrapMediaAction(generated, props.onAlbum);
  const onShare = wrapMediaAction(generated, props.onShare);
  const photoActions = useResultActions({ path: item?.path ?? '', onAlbum, onShare });
  const videoActions = useResultActions({ path: item?.videoPath ?? '', onAlbum, onShare });
  if (!item) {
    return <Screen title={t('result.editedTitle')} onBack={() => props.dispatch({ type: 'pop' })}><Banner tone="error" message={t('result.notFound')} /></Screen>;
  }
  const canUseForStyle = !item.trial || Boolean(item.receipt);
  const quick = props.signedIn ? {
    job: props.quick.jobs[item.id], available: props.available, videoUri: item.videoPath,
    onOpen: () => void props.quick.quote(item), onStart: () => props.quick.start(item), onRetry: () => props.quick.retry(item),
  } : undefined;
  return (
    <Screen title={item.trial ? t('result.title') : t('result.editedTitle')} onBack={() => props.dispatch({ type: 'pop' })}
      headerAction={<IconButton name="trash" label={t('common.delete')} onPress={() => confirmDeleteItem(dialog, item, props.state.items, props.dispatch, t)} />}
      footer={<>
        <ResultActions actions={photoActions} video={item.videoPath ? videoActions : undefined} trial={item.trial} onReport={props.onReport} />
        <Button label={t('result.editBtn')} icon="sliders-horizontal" kind={canUseForStyle ? 'secondary' : 'primary'} onPress={() => props.onEdit(item)} />
        {canUseForStyle && <Button label={t('result.useForStyle')} kind="primary" icon="sparkles" onPress={() => {
          props.onStyle(item.path); props.dispatch({ type: 'useForStyle', itemId: item.id });
        }} />}
      </>}>
      {item.receipt && <Banner tone="info" message={formatReceiptBanner(item.receipt, locale)} />}
      {item.videoReceipt && <Banner tone="info" message={t('result.videoReceipt', { used: formatNum(item.videoReceipt.chargedCredits), after: formatNum(item.videoReceipt.balanceAfter) })} />}
      {!isRemoteCloud && item.watermarked && <Text style={[styles.rowText, { color: palette.textSecondary }]}>{t('quote.watermarkNote')}</Text>}
      {item.trial && <Text style={[styles.eyebrow, { color: palette.textSecondary }]}>ATELIER RESULT</Text>}
      <QuickAnimate key={item.id} visible={!props.state.editor} uri={toImageUri(item.path)} quick={quick}
        frameStyle={[styles.resultFrame, { aspectRatio: 0.8, backgroundColor: palette.surfaceStrong, borderColor: palette.border }]} />
      {showFaceCard(props.state.sessionFaceCardId, item) && (
        <FaceInviteCard tight={tight} onRegisterFace={props.onRegisterFace}
          onClose={() => props.dispatch({ type: 'closeFaceCard', itemId: item.id })} />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  wrap: { flexWrap: 'wrap' },
  fullLine: { flexBasis: '100%' },
  faceInvite: {
    flexDirection: 'row', alignItems: 'center', gap: space.xs,
    borderRadius: radius.card, padding: space.md,
  },
  rowText: { flex: 1, fontSize: fontSize.body, lineHeight: Math.round(fontSize.body * 1.45), includeFontPadding: false },
  eyebrow: { fontSize: 11, lineHeight: 15, fontWeight: '600', letterSpacing: 2.2, includeFontPadding: false },
  resultFrame: { width: '100%', borderRadius: radius.page, borderWidth: 1, overflow: 'hidden' },
});
