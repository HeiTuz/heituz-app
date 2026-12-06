import { useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { useLocale } from './i18n';
import { discardPhotoInput } from './photoInputLifetime';
import { createPhotoChoiceQueue } from './photoChoiceQueue';
import type { PhotoPurpose } from './PhotoChoice';
import type { PickPhoto } from './PreviewApp';

type AcceptPhoto = (path: string, purpose: NonNullable<PhotoPurpose>, assetId?: string) => void;

function useSystemPicker(picker: PickPhoto, takePhoto: PickPhoto | undefined, accept: AcceptPhoto, mounted: { current: boolean }) {
  const { t } = useLocale();
  const [picking, setPicking] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);
  const pickerBusy = useRef(false);
  const run = async (source: PickPhoto, purpose: NonNullable<PhotoPurpose>, message: string) => {
    if (pickerBusy.current) return;
    pickerBusy.current = true;
    setPicking(true);
    setPickError(null);
    try {
      const path = await source();
      if (path && mounted.current) accept(path, purpose);
      else if (path) discardPhotoInput(path);
    } catch {
      if (mounted.current) setPickError(message);
    } finally {
      pickerBusy.current = false;
      if (mounted.current) setPicking(false);
    }
  };
  const fromLibrary = (purpose: NonNullable<PhotoPurpose>) => run(picker, purpose, t('choice.libraryFailed'));
  const fromCamera = takePhoto
    ? (purpose: NonNullable<PhotoPurpose>) => run(takePhoto, purpose, t('choice.cameraFailed'))
    : undefined;
  return { picking, pickError, setPickError, fromLibrary, fromCamera };
}

export function usePhotoChoice(picker: PickPhoto, accept: AcceptPhoto, takePhoto?: PickPhoto) {
  const mounted = useRef(true);
  const [choice, setChoice] = useState<PhotoPurpose>(null);
  const queue = useRef<ReturnType<typeof createPhotoChoiceQueue> | null>(null);
  if (!queue.current) queue.current = createPhotoChoiceQueue(discardPhotoInput, mounted);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      queue.current?.dispose();
    };
  }, []);
  useEffect(() => {
    const current = queue.current;
    if (!current) return;
    current.syncVisible(choice !== null);
    if (Platform.OS !== 'ios' && choice === null && current.hasWaiting()) {
      const frame = requestAnimationFrame(() => { if (mounted.current) current.onDismiss(); });
      return () => cancelAnimationFrame(frame);
    }
    return undefined;
  }, [choice]);
  const system = useSystemPicker(picker, takePhoto, accept, mounted);
  const active = queue.current;
  const close = () => setChoice(null);
  return {
    ...system,
    showChoice: (next: PhotoPurpose) => active.showChoice(next, setChoice),
    choice,
    sheet: {
      visible: choice !== null,
      onClose: close,
      onDismiss: active.onDismiss,
      onPick: () => { if (choice) active.defer(() => void system.fromLibrary(choice), undefined, close); },
      onTakePhoto: system.fromCamera ? () => {
        if (choice && system.fromCamera) active.defer(() => void system.fromCamera?.(choice), undefined, close);
      } : undefined,
      onSample: (path: string, assetId?: string) => {
        if (choice) active.defer(() => accept(path, choice, assetId), path, close);
        else discardPhotoInput(path);
      },
    },
  };
}
