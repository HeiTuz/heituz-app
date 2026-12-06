import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { useI18n } from "../../i18n";
import { downloadUrl, groupSegments, segmentsSession, type SegmentItem, type SegmentView } from "../../lib/segments";
import { isVideoItem } from "../../lib/videoMedia";
import { CloudLoginButton } from "../settings/CreditAccount";
import { SegmentEditEntry } from "../segment-edit/SegmentEditEntry";
import { Button } from "../ui";
import type { GenerateItem } from "../../types";

function SegmentThumbnail({ item }: { readonly item: SegmentItem }) {
  const pattern = useId();
  return <span className="segments-panel__thumbnail">
    <svg aria-hidden="true" width="100%" height="100%">
      <defs><pattern id={pattern} width="16" height="16" patternUnits="userSpaceOnUse">
        <rect width="16" height="16" className="segments-panel__checker-base" />
        <path d="M0 0h8v8H0zM8 8h8v8H8z" className="segments-panel__checker-alt" />
      </pattern></defs>
      <rect width="100%" height="100%" fill={`url(#${pattern})`} />
    </svg>
    <img src={item.url} alt={item.name} loading="lazy" />
  </span>;
}

function SegmentList({ items }: { readonly items: readonly SegmentItem[] }) {
  const { t } = useI18n();
  const [showAll, setShowAll] = useState(false);
  const groups = groupSegments(items);
  const id = useId();
  return <><ul id={id} className="segments-panel__list">{(showAll ? groups : groups.slice(0, 8)).map(group =>
    <li key={group.name}>
      <details className="segments-panel__group" open={group.segments.length === 1}>
        <summary>{group.segments.length > 1 && group.segments[0]
          ? <SegmentThumbnail item={group.segments[0]} /> : null}
          <span>{group.name} ({group.segments.length})</span></summary>
        {group.segments.map(item => <div className="segments-panel__item" key={item.index}>
          <SegmentThumbnail item={item} />
          <Button size="sm" label={t("segments.saveNamed", { name: item.name, index: item.index })}
            onClick={() => downloadUrl(item.url, `${item.name || "segment"}-${item.index}.png`)}>
            {t("segments.save")}
          </Button>
        </div>)}
      </details>
    </li>,
  )}</ul>
    {groups.length > 8 ? <Button size="sm" className="segments-panel__show-all"
      aria-expanded={showAll} aria-controls={id} onClick={() => setShowAll(value => !value)}>
      {showAll ? t("segmentsPanel.showLess") : t("segmentsPanel.showAll", { count: groups.length })}
    </Button> : null}
  </>;
}

export function SegmentStatus({ view, start, filename }: {
  readonly view: SegmentView; readonly start: () => void; readonly filename?: string;
}) {
  const { t } = useI18n();
  switch (view.state) {
    case "ready": return <><p role="status">{t("segments.ready")}</p>{filename ? <SegmentEditEntry filename={filename} /> : null}<SegmentList items={view.items} /></>;
    case "running": return <p role="status">{t("segments.processing")}</p>;
    case "signedOut": return <div className="segments-panel__invite">
      <p role="status">{t("segments.signedOut")}</p>
      <p>{t("segments.signedOutBenefit")}</p>
      <CloudLoginButton t={t} label={t("segments.signIn")} onDone={start} />
    </div>;
    case "failed": {
      const message = view.code === "CLOUD_SEGMENT_RATE_LIMITED" ? t("segments.rateLimited")
        : view.code === "CLOUD_SEGMENT_DISABLED" ? t("segments.unavailable") : t("segments.failed");
      return <><p role="alert">{message}</p>
        <Button size="sm" onClick={start}>{t("segments.retry")}</Button></>;
    }
    case "none": return <><p role="status">{t("segments.waiting")}</p>
      <Button size="sm" onClick={start}>{t("segments.start")}</Button></>;
  }
}

function SavedSegmentsPanel({ filename }: { readonly filename: string }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const view = useSyncExternalStore(segmentsSession.subscribe, () => segmentsSession.snapshot(filename));
  useEffect(() => { void segmentsSession.observe(filename); }, [filename]);
  useEffect(() => { if (expanded) bodyRef.current?.focus(); }, [expanded]);
  const changeExpanded = (value: boolean) => {
    setExpanded(value);
    if (!value) toggleRef.current?.focus();
  };
  const stateKey = { none: "waiting", running: "processing", ready: "ready", failed: "failed", signedOut: "signIn" }[view.state];
  return <aside className="segments-panel" aria-label={t("segments.title")} data-expanded={expanded}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.key === "Escape" && expanded && window.matchMedia("(max-width: 1179px)").matches) {
        event.preventDefault();
        changeExpanded(false);
      }
    }} onKeyUp={event => event.stopPropagation()}
    onMouseDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
    <h2>{t("segments.title")}</h2>
    <button ref={toggleRef} className="segments-panel__toggle" aria-expanded={expanded} aria-controls={id}
      aria-label={t(expanded ? "segmentsPanel.collapse" : "segmentsPanel.expand")}
      onClick={() => changeExpanded(!expanded)}>
      <span className="segments-panel__grab" aria-hidden="true" />
      <span className="segments-panel__peek"><strong>{t("segments.title")}</strong><span>{t(`segments.${stateKey}`)}</span></span>
    </button>
    <div ref={bodyRef} tabIndex={-1} id={id} className="segments-panel__body" data-expanded={expanded}>
      <SegmentStatus view={view} filename={filename} start={() => { void segmentsSession.start(filename); }} />
    </div>
  </aside>;
}

export function SegmentsPanel({ image }: { readonly image: GenerateItem }) {
  if (!image.filename || isVideoItem(image)) return null;
  return <SavedSegmentsPanel key={image.filename} filename={image.filename} />;
}
