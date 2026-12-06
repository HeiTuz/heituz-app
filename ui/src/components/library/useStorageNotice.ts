import { useEffect, useState } from "react";
import { useAppStore } from "../../store/useAppStore";
import { getStorageStatus, type StorageStatus } from "../../lib/api";
import { desktopBridge } from "../../lib/desktopShell";
import { useI18n } from "../../i18n";
import { useGalleryFolderOpen } from "../../hooks/useGalleryFolderOpen";

const STORAGE_NOTICE_DISMISSED_KEY = "imggen2.storageNoticeDismissed.0.09.23";

const UNKNOWN_STORAGE: StorageStatus = {
  generatedDirLabel: "",
  generatedCount: 0,
  state: "unknown",
  doctorCommand: "heituz doctor",
  overrides: { generatedDir: false, configDir: false },
};

function readDismissed(): boolean {
  try {
    return localStorage.getItem(STORAGE_NOTICE_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

/** The storage bar's data: the folder's status (asked once per visit), whether its notice was dismissed, and opening the folder. */
export function useStorageNotice() {
  const { t } = useI18n();
  const showToast = useAppStore((s) => s.showToast);
  const [status, setStatus] = useState<StorageStatus | null>(null);
  const [dismissed, setDismissed] = useState(readDismissed);
  // Read once: the shell does not appear or vanish while the page lives.
  const [desktop] = useState(() => desktopBridge() !== null);
  const { opening, openFolder } = useGalleryFolderOpen(t, showToast, setStatus, status, desktop);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const next = await getStorageStatus();
        if (!cancelled) setStatus(next);
      } catch {
        if (!cancelled) setStatus(UNKNOWN_STORAGE);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  function dismiss() {
    setDismissed(true);
    try {
      localStorage.setItem(STORAGE_NOTICE_DISMISSED_KEY, "1");
    } catch {
      // Storage-disabled browsers can still hide it for the current session.
    }
  }

  return { status, dismissed, opening, openFolder, dismiss, desktop };
}
