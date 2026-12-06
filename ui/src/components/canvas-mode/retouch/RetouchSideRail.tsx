import { useRef } from "react";
import { useI18n } from "../../../i18n";
import { sidebarLabels } from "../../../i18n/retouchSidebar";
import { CLIP_OFF } from "../../../lib/retouch/renderer";
import { panelOfTab } from "./retouchPanelModel";
import type { RetouchController, RetouchTab } from "./useCanvasRetouch";
import { PhosphorIcon, type PhosphorName } from "../../icons/MenuIcons";

// The three recipe panels and, last, the saved presets of the photo editor.
const PANELS = ["color", "locals", "portrait", "presets"] as const;
type RailEntry = (typeof PANELS)[number];
const ICONS = {
  color: "sliders-horizontal",
  locals: "selection",
  portrait: "users-three",
  presets: "bookmark-simple",
} as const satisfies Record<RailEntry, PhosphorName>;

export function RetouchSideRail({ retouch, presetsOpen, setPresetsOpen }: { readonly retouch: RetouchController; readonly presetsOpen: boolean; readonly setPresetsOpen: (open: boolean) => void }) {
  const { locale, t } = useI18n();
  const labels = sidebarLabels(locale);
  const active: RailEntry = presetsOpen ? "presets" : panelOfTab(retouch.tab);
  const labelOf = (entry: RailEntry): string => entry === "presets" ? t("photoEdit.presets") : labels[entry];
  const lastColor = useRef<RetouchTab>("color");
  const choose = (panel: RailEntry) => {
    if (active === "color") lastColor.current = retouch.tab;
    if (panel === "presets") { setPresetsOpen(true); return; }
    setPresetsOpen(false);
    retouch.setTab(panel === "color" ? lastColor.current : panel);
    retouch.setPickMode(null);
    retouch.setGradeRange(null);
    retouch.setClipToggle(CLIP_OFF);
  };
  return <div className="canvas-retouch__rail" role="tablist" aria-label={labels.railAria} aria-orientation="vertical">
    {PANELS.map((panel, index) => <button type="button" role="tab" id={`retouch-${panel}-tab`} key={panel}
      className="canvas-retouch__rail-tab" aria-label={labelOf(panel)}
      title={labelOf(panel)}
      aria-controls={`retouch-${panel}-panel`} aria-selected={active === panel} tabIndex={active === panel ? 0 : -1}
      onClick={() => choose(panel)} onKeyDown={(event) => {
        const nextIndex = event.key === "ArrowDown" ? (index + 1) % PANELS.length
          : event.key === "ArrowUp" ? (index + PANELS.length - 1) % PANELS.length
            : event.key === "Home" ? 0 : event.key === "End" ? PANELS.length - 1 : null;
        const next = nextIndex === null ? undefined : PANELS[nextIndex];
        if (!next) return;
        event.preventDefault();
        choose(next);
        document.getElementById(`retouch-${next}-tab`)?.focus();
      }}>
      <PhosphorIcon name={ICONS[panel]} weight={active === panel ? "bold" : "regular"} size={24} />
    </button>)}
  </div>;
}
