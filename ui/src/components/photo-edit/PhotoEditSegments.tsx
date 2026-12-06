import { useEffect, useSyncExternalStore } from "react";
import { useI18n } from "../../i18n";
import { segmentsSession } from "../../lib/segments";
import { isVideoItem } from "../../lib/videoMedia";
import { SegmentStatus } from "../canvas-mode/SegmentsPanel";
import type { GenerateItem } from "../../types";

function SavedPhotoSegments({ filename }: { readonly filename: string }) {
  const { t } = useI18n();
  const snapshot = () => segmentsSession.snapshot(filename);
  const view = useSyncExternalStore(segmentsSession.subscribe, snapshot, snapshot);
  // Reading existing cut-outs is safe; opening a personal photo never grants upload permission.
  useEffect(() => { void segmentsSession.observe(filename); }, [filename]);
  return <section className="segments-panel segments-panel--photo" aria-label={t("segments.title")}
    onKeyDown={event => event.stopPropagation()} onKeyUp={event => event.stopPropagation()}>
    <h2>{t("segments.title")}</h2>
    <p>{t("segmentsPanel.explicitStart")}</p>
    <SegmentStatus view={view} filename={filename} start={() => { void segmentsSession.start(filename); }} />
  </section>;
}

export function PhotoEditSegments({ image }: { readonly image: GenerateItem }) {
  if (!image.filename || isVideoItem(image)) return null;
  return <SavedPhotoSegments key={image.filename} filename={image.filename} />;
}
