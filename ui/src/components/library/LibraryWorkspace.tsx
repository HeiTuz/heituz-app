import { useEffect, useLayoutEffect } from "react";
import { getGalleryItemKey } from "../../lib/galleryNavigation";
import { videoExtensionOwner } from "../../lib/videoExtendStream";
import { useAppStore } from "../../store/useAppStore";
import { refreshHistoryFromServer } from "../../store/storeHistoryRefresh";
import { LibraryResultsPane } from "./LibraryResultsPane";
import { TrashWorkspace } from "./TrashWorkspace";

/**
 * One full-screen library: generated results and trash. Coming into it
 * starts the results on the range chosen in settings; switching tabs inside it keeps whatever range was picked. It also opens on
 * the result the studio was showing, when the user picked another one there since the last visit (the result restored at launch
 * does not count); otherwise the viewer follows the most recent result or keeps the place it had. Coming in also asks the server
 * for results newer than the app's history, so what was added behind the app's back is in the list. Each tab opens on its grid of
 * thumbnails, whatever view the last visit ended on; a double click on a thumbnail brings the viewer up.
 */
export function LibraryWorkspace() {
  const tab = useAppStore((s) => s.libraryTab);
  useLayoutEffect(() => {
    const { galleryScope, galleryDefaultScope } = useAppStore.getState();
    if (galleryScope !== galleryDefaultScope) useAppStore.setState({ galleryScope: galleryDefaultScope });
    const { currentImage, libraryStudioSeen, setLibrarySelection } = useAppStore.getState();
    const studioResult = currentImage ? getGalleryItemKey(currentImage) : null;
    if (studioResult && studioResult !== libraryStudioSeen) setLibrarySelection("results", studioResult);
    useAppStore.setState({ libraryStudioSeen: studioResult });
  }, []);
  // Coming into the library, and into the other tab, starts on the grid.
  useLayoutEffect(() => { useAppStore.setState({ libraryView: "grid", libraryFocusReturn: false }); }, [tab]);
  // The list reads the history the app loaded at launch; what the server gained since (an import, another window) comes in now.
  useEffect(() => { void refreshHistoryFromServer(useAppStore.setState, useAppStore.getState); }, []);
  // The details panel that mounts the result actions can be folded, or the grid or the other tab up, so the actions are not
  // always there to end a running video extension when the library is left. This screen is, for as long as the library is. The
  // settings screen takes its place without leaving the mode, and that is not leaving.
  useEffect(() => () => {
    if (useAppStore.getState().uiMode !== "library") videoExtensionOwner.releaseView();
  }, []);
  if (tab === "trash") return <TrashWorkspace />;
  return <LibraryResultsPane />;
}
