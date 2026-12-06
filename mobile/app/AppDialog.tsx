import { createContext, useContext, useRef, useState, type ReactNode } from 'react';
import { Modal, Platform, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';

import { useLocale } from './i18n';
import { Button, type ButtonKind } from './shell';
import { fontSize, radius, space, usePalette } from './theme';

type Action = { label: string; kind?: ButtonKind; onPress?: () => void };
type Dialog = { title: string; message?: string; actions?: readonly Action[] };
const DialogContext = createContext<(dialog: Dialog) => void>(() => {});
const DialogVisibleContext = createContext(false);

export function useAppDialog() {
  return useContext(DialogContext);
}

export function useDialogVisible() {
  return useContext(DialogVisibleContext);
}

export function AppDialogProvider({ children }: { children: ReactNode }) {
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [visible, setVisible] = useState(false);
  const finish = useRef<(() => void) | null>(null);
  const open = (next: Dialog) => {
    if (finish.current) return;
    setDialog(next);
    setVisible(true);
  };
  const didClose = () => {
    const action = finish.current;
    finish.current = null;
    setDialog(null);
    action?.();
  };
  const close = (action?: () => void) => {
    if (finish.current) return;
    finish.current = action ?? (() => {});
    setVisible(false);
    if (Platform.OS !== 'ios') didClose();
  };
  return <DialogContext.Provider value={open}>
    <DialogVisibleContext.Provider value={dialog !== null}>
      <View style={styles.background} accessibilityElementsHidden={dialog !== null}
        importantForAccessibility={dialog ? 'no-hide-descendants' : 'auto'}>{children}</View>
      <Modal transparent visible={visible} statusBarTranslucent navigationBarTranslucent supportedOrientations={['portrait', 'landscape-left', 'landscape-right']} onRequestClose={() => close()} onDismiss={didClose}>
        {dialog && <DialogCard dialog={dialog} close={close} />}
      </Modal>
    </DialogVisibleContext.Provider>
  </DialogContext.Provider>;
}

function DialogCard({ dialog, close }: { dialog: Dialog; close: (action?: () => void) => void }) {
  const palette = usePalette();
  const { t } = useLocale();
  const { height } = useWindowDimensions();
  const actions: readonly Action[] = dialog.actions ?? [{ label: t('dialog.ok'), kind: 'primary' }];
  return <View style={[styles.overlay, { backgroundColor: palette.scrim }]} accessibilityViewIsModal
    onAccessibilityEscape={() => close()}>
    <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]}>
      <ScrollView bounces={false} style={{ maxHeight: Math.round(height * 0.7) }} contentContainerStyle={styles.content}>
        <Text accessibilityRole="alert" style={[styles.title, { color: palette.text }]}>{dialog.title}</Text>
        {dialog.message && <Text style={[styles.message, { color: palette.textSecondary }]}>{dialog.message}</Text>}
        {actions.map((action) => <Button key={action.label} label={action.label} kind={action.kind}
          onPress={() => close(action.onPress)} />)}
      </ScrollView>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  background: { flex: 1 },
  overlay: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: space.lg },
  card: { width: '100%', maxWidth: 360, maxHeight: '85%', borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  content: { gap: space.sm, padding: space.lg },
  title: { fontSize: fontSize.heading, lineHeight: Math.round(fontSize.heading * 1.35), fontWeight: '600', includeFontPadding: false },
  message: { fontSize: fontSize.body, lineHeight: Math.round(fontSize.body * 1.55), marginBottom: space.sm, includeFontPadding: false },
});
