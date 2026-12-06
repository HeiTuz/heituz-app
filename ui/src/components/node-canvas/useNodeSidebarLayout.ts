import { useEffect } from "react";
import { useIsMobile } from "../../hooks/useIsMobile";
import { useAppStore } from "../../store/useAppStore";

export function useNodeSidebarLayout(openProperties: (tab: "properties") => void): boolean {
  const isMobile = useIsMobile();
  useEffect(() => {
    const open = () => { if (isMobile) openProperties("properties"); };
    window.addEventListener("imggen2.node-properties", open);
    return () => window.removeEventListener("imggen2.node-properties", open);
  }, [isMobile, openProperties]);
  useEffect(() => {
    const viewport = window.matchMedia("(min-width: 801px) and (max-width: 1180px)");
    const closeDrawer = () => {
      if (viewport.matches) useAppStore.setState({ rightPanelOpen: false });
    };
    closeDrawer();
    viewport.addEventListener("change", closeDrawer);
    return () => viewport.removeEventListener("change", closeDrawer);
  }, []);
  return isMobile;
}
