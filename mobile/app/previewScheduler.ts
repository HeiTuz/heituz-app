type PreviewCallbacks<Input, Image> = {
  scheduleFrame: (draw: () => void) => () => void;
  render: (input: Input) => Promise<Image>;
  publish: (image: Image) => void;
  discard: (image: Image) => void;
  reportError: (error: unknown) => void;
  setDrawing: (drawing: boolean) => void;
};

type SchedulerState<Input> = {
  pending: Input | undefined;
  running: boolean;
  disposed: boolean;
  cancelFrame: (() => void) | undefined;
};

function reserveFrame<Input extends object, Image>(
  state: SchedulerState<Input>,
  callbacks: PreviewCallbacks<Input, Image>,
) {
  state.cancelFrame = callbacks.scheduleFrame(() => {
    state.cancelFrame = undefined;
    if (!state.disposed && !state.running && state.pending) void runDraw(state, callbacks, state.pending);
  });
}

async function runDraw<Input extends object, Image>(
  state: SchedulerState<Input>,
  callbacks: PreviewCallbacks<Input, Image>,
  input: Input,
) {
  state.pending = undefined;
  state.running = true;
  // Reserve the next frame even before another input arrives.
  reserveFrame(state, callbacks);
  try {
    const image = await callbacks.render(input);
    if (state.disposed) callbacks.discard(image);
    else callbacks.publish(image);
  } catch (error) {
    if (!state.disposed && !state.pending) callbacks.reportError(error);
  } finally {
    state.running = false;
    if (!state.disposed && !state.pending) {
      state.cancelFrame?.();
      state.cancelFrame = undefined;
      callbacks.setDrawing(false);
    } else if (!state.disposed && state.pending && !state.cancelFrame) {
      void runDraw(state, callbacks, state.pending);
    }
  }
}

export function createPreviewScheduler<Input extends object, Image>(callbacks: PreviewCallbacks<Input, Image>) {
  const state: SchedulerState<Input> = { pending: undefined, running: false, disposed: false, cancelFrame: undefined };
  return {
    submit(input: Input) {
      if (state.disposed) return;
      state.pending = input;
      if (!state.running && !state.cancelFrame) {
        reserveFrame(state, callbacks);
        callbacks.setDrawing(true);
      }
    },
    cancel() {
      state.pending = undefined;
      state.cancelFrame?.();
      state.cancelFrame = undefined;
      if (!state.running) callbacks.setDrawing(false);
    },
    dispose() {
      state.disposed = true;
      state.pending = undefined;
      state.cancelFrame?.();
      state.cancelFrame = undefined;
    },
  };
}
