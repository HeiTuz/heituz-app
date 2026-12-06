import { useEffect } from "react";
import { useIsMobile } from "../hooks/useIsMobile";
import { useUpdateStatus } from "../hooks/useUpdateStatus";
import { t } from "../i18n";
import { claimUpdateNotice } from "../lib/updateStore";
import { useAppStore } from "../store/useAppStore";
import { UpdateIndicator } from "./UpdateIndicator";

let noticeShown = false;

export function UpdateNoticeHost() {
  useUpdateStatus();
  const isMobile = useIsMobile();
  const settingsOpen = useAppStore((state) => state.settingsOpen);
  useEffect(() => {
    let alive = true;
    void claimUpdateNotice().then((version) => {
      if (!alive || !version || noticeShown) return;
      noticeShown = true;
      useAppStore.getState().showToast(t("update.updatedTo", { version }), false);
    });
    return () => { alive = false; };
  }, []);
  return isMobile && !settingsOpen ? <UpdateIndicator variant="floating" /> : null;
}
