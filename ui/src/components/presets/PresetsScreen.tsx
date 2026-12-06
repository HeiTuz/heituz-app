import { useEffect, useRef, useState } from "react";
import { useI18n } from "../../i18n";
import { navigateTo } from "../../lib/navigate";
import { feedFilterLabel } from "../../lib/presetFeedModel";
import { showPresetDetail, usePresetDetail } from "../../store/presetScreenStore";
import { FeedCard } from "./FeedCard";
import { PresetDetail } from "./PresetDetail";
import { usePresetList, type PresetList } from "./usePresetFeed";
import "../../styles/preset-feed.css";

/** Only groups present in the curated feed, each with its item count. */
function FamilySelect({ list, family, onPick }: { list: PresetList; family: string | null; onPick: (family: string | null) => void }) {
  const { t } = useI18n();
  if (list.families.length === 0) return null;
  return (
    <select className="preset-screen__select" aria-label={t("presets.familyLabel")} value={family ?? ""} onChange={(event) => onPick(event.target.value || null)}>
      <option value="">{t("presets.familyAll")}</option>
      {list.families.map((entry) => <option key={entry.family} value={entry.family}>{`${feedFilterLabel(entry.family, t)} (${entry.count})`}</option>)}
    </select>
  );
}

function ListBody({ list, filtered, onClear }: { list: PresetList; filtered: boolean; onClear: () => void }) {
  const { t } = useI18n();
  if (list.status === "loading" && list.presets.length === 0) return <p className="preset-screen__state" role="status">{t("home.feed.loading")}</p>;
  if (list.status === "error") {
    return <div className="preset-screen__state" role="alert"><p>{t("presets.loadFailed")}</p><button type="button" className="preset-button" onClick={list.retry}>{t("presets.retry")}</button></div>;
  }
  if (list.status === "empty") {
    return <div className="preset-screen__state"><p>{t("presets.emptyFeed")}</p></div>;
  }
  if (list.presets.length === 0) {
    return <div className="preset-screen__state"><p>{t("presets.noMatch")}</p>{filtered ? <button type="button" className="preset-button" onClick={onClear}>{t("presets.clearFilters")}</button> : null}</div>;
  }
  return (
    <>
      <div className="home-presets__grid" role="list" aria-label={t("presets.listLabel")}>
        {list.presets.map((preset, index) => <div key={preset.id} role="listitem" className="home-presets__item"><FeedCard preset={preset} eager={index < 4} onOpen={showPresetDetail} /></div>)}
      </div>
      {list.hasMore ? <button type="button" className="preset-button preset-screen__more" disabled={list.loadingMore} onClick={list.loadMore}>{list.loadingMore ? t("common.loading") : t("presets.loadMore")}</button> : null}
    </>
  );
}

function ThreadsPanel() {
  const { t } = useI18n();
  const [family, setFamily] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const list = usePresetList({ family, query });
  const filtered = family !== null || query.trim() !== "";
  return (
    <>
      <div className="preset-screen__toolbar">
        <input type="search" className="gallery__search preset-screen__search" value={query} onChange={(event) => setQuery(event.target.value)}
          aria-label={t("presets.searchLabel")} placeholder={t("presets.searchPlaceholder")} />
        <FamilySelect list={list} family={family} onPick={setFamily} />
        {list.status === "ready" ? <p className="preset-screen__count" role="status" aria-live="polite">{t("presets.count", { count: list.total })}</p> : null}
      </div>
      <ListBody list={list} filtered={filtered} onClear={() => { setFamily(null); setQuery(""); }} />
    </>
  );
}

/**
 * The full list of style presets, opened from home's "more" button (`#presets`; home stays lit in the rail): the presets of the
 * feed, newest first, narrowed by family or by words in the title or prompt. A card opens the preset's details; choosing a style
 * fills the create form and never generates.
 */
export function PresetsScreen() {
  const { t } = useI18n();
  const detail = usePresetDetail((state) => state.preset);
  const heading = useRef<HTMLHeadingElement>(null);
  // Coming from home leaves the focus on a button that is gone; the screen's heading takes it (unless the details open at once).
  useEffect(() => { if (usePresetDetail.getState().preset === null) heading.current?.focus(); }, []);
  return (
    <div className="preset-screen">
      <header className="preset-screen__header">
        <button type="button" className="preset-screen__back" onClick={() => navigateTo("home")}>{t("presets.back")}</button>
        <h1 ref={heading} tabIndex={-1}>{t("presets.title")}</h1>
      </header>
      <div className="preset-screen__panel"><ThreadsPanel /></div>
      {detail ? <PresetDetail preset={detail} onClose={() => showPresetDetail(null)} /> : null}
    </div>
  );
}
