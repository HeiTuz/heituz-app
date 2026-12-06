import { useEffect, useState } from 'react';
import { Modal, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { AppSafeArea } from './AppSafeArea';

import { albumScrollBenchTarget } from './albumScrollBench';
import { libraryGridItems } from './firstFlow';
import type { WorkItem } from './firstFlow';
import { useLocale } from './i18n';
import { Button, EmptyState, PhotoGrid, Screen, SegmentedControl } from './shell';
import { TrialAlbum, useTrialAlbum } from './TrialAlbum';
import { space, useAppLayout } from './theme';

export type PhotoPurpose = 'style' | 'editor' | 'viewer' | null;

type Segment = 'works' | 'photos';

type Props = {
  visible: boolean;
  onClose: () => void;
  onDismiss: () => void;
  onPick: () => void;
  onTakePhoto?: () => void;
  onSample: (path: string, assetId?: string) => void;
  album: ReturnType<typeof useTrialAlbum>;
  items: WorkItem[];
  purpose: PhotoPurpose;
};

export function PhotoChoice(props: Props) {
  const { t } = useLocale();
  const [segment, setSegment] = useState<Segment>(
    () => albumScrollBenchTarget() === 'sheet' ? 'photos' : 'works',
  );
  useEffect(() => {
    if (props.visible) setSegment(albumScrollBenchTarget() === 'sheet' ? 'photos' : 'works');
  }, [props.visible]);
  return (
    <Modal visible={props.visible} animationType="slide" presentationStyle="pageSheet" statusBarTranslucent navigationBarTranslucent supportedOrientations={['portrait', 'landscape-left', 'landscape-right']} onRequestClose={props.onClose} onDismiss={props.onDismiss}>
      <AppSafeArea>
        <Screen title={t('choice.title')} onBack={props.onClose} dismiss listBody={segment === 'photos'}
          fixedTop={<ChoiceBar purpose={props.purpose} segment={segment} onPick={props.onPick} onTakePhoto={props.onTakePhoto} onSegment={setSegment} />}>
          <ChoiceBody {...props} segment={segment} />
        </Screen>
      </AppSafeArea>
    </Modal>
  );
}

function ChoiceBar(props: { purpose: PhotoPurpose; segment: Segment; onPick: () => void; onTakePhoto?: () => void; onSegment: (value: Segment) => void }) {
  const { t } = useLocale();
  const { height } = useWindowDimensions();
  const compact = useAppLayout().compactHeight;
  return (
    <ScrollView style={compact ? { maxHeight: height * 0.3 } : undefined} contentContainerStyle={styles.fixed}>
      <Button label={t('choice.allPhotos')} icon="image" onPress={props.onPick} />
      {props.onTakePhoto ? (
        <Button label={t('choice.takePhoto')} icon="video-camera" onPress={props.onTakePhoto} />
      ) : props.purpose === 'style' ? (
        <Button label={t('choice.takePhoto')} onPress={props.onPick} accessibilityHint={t('choice.allPhotos')} />
      ) : null}
        <SegmentedControl
          options={[{ value: 'works', label: t('library.works') }, { value: 'photos', label: t('library.photos') }]}
          value={props.segment}
          onChange={props.onSegment}
        />
    </ScrollView>
  );
}

function ChoiceBody(props: Props & { segment: Segment }) {
  if (props.segment === 'works') return <WorksGrid items={props.items} onSample={props.onSample} />;
  return (
    <View style={styles.list}>
      <TrialAlbum album={props.album} sheet visible={props.visible} onPick={props.onPick} onView={props.onSample} />
    </View>
  );
}

function WorksGrid(props: { items: WorkItem[]; onSample: (path: string) => void }) {
  const { t, locale } = useLocale();
  const works = libraryGridItems(props.items, locale);
  if (works.length === 0) {
    return <EmptyState icon="image-square" message={t('choice.emptyWorks')} />;
  }
  return <PhotoGrid items={works} onPress={(id) => {
    const photo = works.find((entry) => entry.id === id);
    if (photo) props.onSample(photo.path);
  }} />;
}

const styles = StyleSheet.create({
  fixed: { gap: space.sm },
  list: { flex: 1 },
});
