import { useAppStore } from "../store/useAppStore";
import { hashOfState } from "./navigate";
import { createViewerHistory } from "./viewerHistory";

/**
 * Connects the library's viewer to the browser history (see viewerHistory.ts): Back, the mouse's back button and a phone's back
 * gesture close the viewer and land on the thumbnail that was up. Returns the function that detaches it.
 */
export function installViewerHistory(): () => void {
  const controller = createViewerHistory({
    history: window.history,
    read: () => {
      const state = useAppStore.getState();
      const library = state.uiMode === "library";
      return { showing: library && state.libraryView === "viewer", screenHash: hashOfState(state), canReopen: library && !state.settingsOpen };
    },
    openViewer: () => useAppStore.getState().setLibraryView("viewer"),
    closeViewer: () => useAppStore.getState().closeLibraryViewer(),
  });
  controller.start();
  controller.sync();
  const unsubscribe = useAppStore.subscribe(controller.sync);
  window.addEventListener("popstate", controller.popstate);
  return () => {
    unsubscribe();
    window.removeEventListener("popstate", controller.popstate);
  };
}
