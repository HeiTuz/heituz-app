import { useI18n } from "../../i18n";
import { useIsMobile } from "../../hooks/useIsMobile";
import { GalleryStorageBar } from "../gallery/GalleryStorageBar";
import type { LibraryResults } from "./useLibraryResults";

/** The disk-space notice under the header of the results tab, in either view. */
export function ResultsStorageBar({ results }: { results: LibraryResults }) {
  const { t } = useI18n();
  const { storage, filters } = results;
  const phone = useIsMobile();
  return <GalleryStorageBar status={storage.status} dismissed={storage.dismissed} onOpenFolder={() => void storage.openFolder()}
    opening={storage.opening} onDismiss={storage.dismiss} t={t} desktop={storage.desktop}
    emptyLibrary={!filters.hasAny} phone={phone} />;
}
