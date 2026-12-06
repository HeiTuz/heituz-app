import { useEffect, useRef } from 'react';
import { BackHandler, Platform } from 'react-native';

export function useAndroidBack(enabled: boolean, onBack: () => boolean | void) {
  const handlerRef = useRef(onBack);
  handlerRef.current = onBack;
  useEffect(() => {
    if (Platform.OS !== 'android' || !enabled) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => handlerRef.current() !== false);
    return () => subscription.remove();
  }, [enabled]);
}
