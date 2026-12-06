import { useIsMobile } from "../../hooks/useIsMobile";
import { useAppStore } from "../../store/useAppStore";
import { ContinueChip } from "./ContinueChip";
import { PhoneConnectCard, useConnectCardVisible } from "./PhoneConnectCard";
import { ShellNotice } from "./ShellNotice";

/**
 * The common area above every screen (R5): a stack that floats over the screen's top edge and takes no room of its own, so no screen moves
 * when it appears. It holds, in this order, the phone's connect card (styles screen only), the one-line notice and the continue chip. Each
 * draws nothing when it has nothing to say. The phone's account chip is not here: the home screen's own head holds it (`HomeHero`).
 */
export function ShellTray() {
  const isMobile = useIsMobile();
  const cardVisible = useConnectCardVisible(isMobile);
  const onHome = useAppStore((s) => s.uiMode === "home" && !s.settingsOpen);
  return (
    <div className="shell-tray" data-testid="shell-tray">
      {cardVisible ? <PhoneConnectCard /> : null}
      {/* The home screen has a connect card of its own, and the phone's styles screen has the one above: neither asks twice. */}
      <ShellNotice suppressConnect={cardVisible || onHome} />
      <ContinueChip />
    </div>
  );
}
