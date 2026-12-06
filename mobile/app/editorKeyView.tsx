import { Platform, requireNativeComponent, UIManager, type ViewProps } from "react-native";

const viewName = "HeiTuzEditorKeyView";

type EditorKeyAction = "increment" | "decrement" | "undo" | "redo";
export type EditorKeyEvent = { nativeEvent: { action?: EditorKeyAction } };
type EditorKeyProps = ViewProps & {
  enabled?: boolean;
  onEditorKey?: (event: EditorKeyEvent) => void;
};
type EditorKeyNative = ReturnType<typeof requireNativeComponent<EditorKeyProps>>;

let registered: EditorKeyNative | null = null;

function editorKeyNative(): EditorKeyNative | null {
  if (Platform.OS !== "ios") return null;
  if (registered) return registered;
  const manager = UIManager as typeof UIManager & { hasViewManagerConfig?: (name: string) => boolean };
  if (typeof manager.hasViewManagerConfig !== "function" || !manager.hasViewManagerConfig(viewName)) {
    return null;
  }
  registered = requireNativeComponent<EditorKeyProps>(viewName);
  return registered;
}

export function EditorKeyView(props: EditorKeyProps) {
  const Native = editorKeyNative();
  if (!Native) return null;
  return <Native {...props} />;
}

type KeyChanges = {
  undo: () => void;
  redo: () => void;
  isDragging: () => boolean;
  bindSlider: { current: ((step: 1 | -1) => void) | null };
};

export function EditorKeyBridge({ changes, enabled }: { changes: KeyChanges; enabled: boolean }) {
  const onEditorKey = (event: EditorKeyEvent) => {
    if (!enabled || changes.isDragging()) return;
    const action = event.nativeEvent.action;
    if (action === "undo") changes.undo();
    else if (action === "redo") changes.redo();
    else if (action === "increment" || action === "decrement") changes.bindSlider.current?.(action === "increment" ? 1 : -1);
  };
  return <EditorKeyView enabled={enabled} onEditorKey={onEditorKey} pointerEvents="none"
    style={{ position: "absolute", width: 1, height: 1, opacity: 0 }} />;
}
