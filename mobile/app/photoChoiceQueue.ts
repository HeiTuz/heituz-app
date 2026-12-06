export type ChoiceTarget = "style" | "editor" | "viewer" | null;
export type WaitingChoice = { run: () => void; path?: string };
export const CHOICE_DISMISS_FALLBACK_MS = 450;

type QueueBox = {
  waiting: WaitingChoice | null;
  timer: ReturnType<typeof setTimeout> | null;
  wasVisible: boolean;
};

function stopTimer(box: QueueBox) {
  if (box.timer === null) return;
  clearTimeout(box.timer);
  box.timer = null;
}

function dropWaiting(box: QueueBox, discard: (path: string) => void) {
  stopTimer(box);
  if (box.waiting?.path) discard(box.waiting.path);
  box.waiting = null;
}

function flushWaiting(box: QueueBox) {
  stopTimer(box);
  const action = box.waiting;
  box.waiting = null;
  action?.run();
}

export function createPhotoChoiceQueue(
  discard: (path: string) => void,
  mounted: { current: boolean },
  fallbackMs = CHOICE_DISMISS_FALLBACK_MS,
) {
  const box: QueueBox = { waiting: null, timer: null, wasVisible: false };
  return {
    hasWaiting: () => box.waiting !== null,
    defer(run: () => void, path: string | undefined, close: () => void) {
      if (box.waiting) {
        if (path && path !== box.waiting.path) discard(path);
        return;
      }
      box.waiting = { run, path };
      close();
    },
    showChoice(next: ChoiceTarget, setChoice: (value: ChoiceTarget) => void) {
      if (box.waiting) dropWaiting(box, discard);
      setChoice(next);
    },
    onDismiss: () => flushWaiting(box),
    syncVisible(visible: boolean) {
      if (box.wasVisible && !visible && box.waiting) {
        stopTimer(box);
        box.timer = setTimeout(() => {
          box.timer = null;
          if (mounted.current) flushWaiting(box);
        }, fallbackMs);
      }
      box.wasVisible = visible;
    },
    dispose: () => dropWaiting(box, discard),
  };
}
