import { useI18n } from "../../i18n";
import { getImageModelShortLabel } from "../../lib/imageModels";
import { buildProvenanceView } from "../../lib/provenance";
import type { GenerateItem } from "../../types";
import { MetadataList, MetadataListItem } from "../ui";

const REQUESTED_PIXELS = /^(\d+)x(\d+)$/i;

/**
 * The size row: the pixels the file really has, and, when a pixel size was asked for and the file came back different,
 * what was asked. Without a measurement it keeps showing the requested size, as before.
 */
function sizeRow(item: GenerateItem, requestedNote: (size: string) => string): string | null {
  const requested = item.size ?? null;
  if (!item.width || !item.height) return requested ? requested.replace("x", "×") : null;
  const actual = `${item.width}×${item.height}`;
  const match = requested ? REQUESTED_PIXELS.exec(requested) : null;
  if (!match || (Number(match[1]) === item.width && Number(match[2]) === item.height)) return actual;
  return `${actual} · ${requestedNote(`${match[1]}×${match[2]}`)}`;
}

/** The short facts of a result in the information panel; the full record is behind the actions' "info". */
export function ResultMeta({ item }: { item: GenerateItem }) {
  const { t, locale } = useI18n();
  const model = getImageModelShortLabel(item.model, item.provider);
  const sourceImageFilename = item.video?.sourceImageFilename;
  const { derivation } = buildProvenanceView({
    ...item,
    sourceImageFilename: typeof sourceImageFilename === "string" ? sourceImageFilename : null,
  });
  const rows: Array<[string, string]> = [];
  if (item.createdAt) rows.push([t("assets.detailCreated"), new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(item.createdAt))]);
  if (model) rows.push([t("metadata.model"), model]);
  if (derivation) rows.push([t("metadata.derivation"), t(`provenance.${derivation}`)]);
  const size = sizeRow(item, (requested) => t("pixels.requestedNote", { size: requested }));
  if (size) rows.push([t("metadata.size"), size]);
  if (item.quality) rows.push([t("metadata.quality"), item.quality]);
  if (rows.length === 0) return null;
  return (
    <div className="library-info__facts">
      <MetadataList>{rows.map(([label, value]) => <MetadataListItem key={label} label={label}>{value}</MetadataListItem>)}</MetadataList>
    </div>
  );
}
