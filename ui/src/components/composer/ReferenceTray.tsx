import type { TrayItem } from "../../lib/referenceTray";
import { useI18n } from "../../i18n";

type ReferenceTrayProps = {
  items: readonly TrayItem[];
  limit: number;
  onRemove: (tokenId: string) => void;
  onAdd: () => void;
  /** Opens the result an attachment was taken from; without it the badge is only a label. */
  onOpenOrigin?: ((filename: string) => void) | undefined;
};

function generatedThumbnail(path: string | undefined): string | undefined {
  if (!path) return undefined;
  if (path.startsWith("/generated/")) return path;
  return `/generated/${path.split("/").map(encodeURIComponent).join("/")}`;
}

function trayThumbnail(item: TrayItem): string | undefined {
  if (item.kind === "attachment") return item.source.dataUrl;
  return item.source.thumbnailUrl
    ?? generatedThumbnail(item.source.referenceFilenames[0]);
}

/** The stored result an attachment was taken from, if it was. */
function originOf(item: TrayItem): string | null {
  return item.kind === "attachment" ? item.source.resultFilename ?? null : null;
}

/** The file an attachment came from, by the name it has there: the stored result it was taken from, else the file that was picked. Data, so not translated. */
function fileNameOf(item: TrayItem): string | undefined {
  if (item.kind !== "attachment") return undefined;
  return item.source.resultFilename ?? item.source.originalName;
}

interface SlotProps { readonly item: TrayItem; readonly index: number; readonly limit: number; readonly onRemove: (tokenId: string) => void; readonly onOpenOrigin?: ((filename: string) => void) | undefined }

function TraySlot({ item, index, limit, onRemove, onOpenOrigin }: SlotProps) {
  const { t } = useI18n();
  const thumbnail = trayThumbnail(item);
  const origin = originOf(item);
  const fileName = fileNameOf(item);
  return (
    <div className="composer__tray-slot" role="listitem" title={fileName} aria-label={`@${item.tag}, ${index + 1}/${limit}${fileName ? `, ${fileName}` : ""}`}>
      <span className="composer__tray-thumbnail">
        {thumbnail ? (
          <img src={thumbnail} alt="" loading="lazy" decoding="async" />
        ) : (
          <span className="composer__tray-thumbnail-empty" aria-hidden="true">@</span>
        )}
        <button
          type="button"
          className="composer__tray-remove"
          onClick={() => onRemove(item.tokenId)}
          aria-label={`${t("prompt.refRemoveAria", { n: index + 1 })}: @${item.tag}`}
        >
          ×
        </button>
      </span>
      <span className="composer__tray-tag" title={`@${item.tag}`}>@{item.tag}</span>
      {origin && onOpenOrigin ? (
        <button type="button" className="composer__tray-origin" onClick={() => onOpenOrigin(origin)} title={t("chain.openOriginal")} aria-label={`${t("chain.fromResult")}: ${t("chain.openOriginal")}`}>
          {t("chain.fromResult")}
        </button>
      ) : origin ? <span className="composer__tray-origin">{t("chain.fromResult")}</span> : null}
    </div>
  );
}

export function ReferenceTray({ items, limit, onRemove, onAdd, onOpenOrigin }: ReferenceTrayProps) {
  const { t } = useI18n();
  const overLimit = items.length > limit;
  const full = items.length >= limit;
  // With nothing attached the toolbar's clip button is the one way in; a dashed "+" slot beside it would be a second button for the same file picker.
  if (items.length === 0) return null;

  return (
    <div className="composer__tray-wrap">
      <div
        className="composer__tray"
        role="list"
        aria-label={t("prompt.trayAria", { count: items.length, max: limit })}
      >
        {items.map((item, index) => (
          <TraySlot key={item.tokenId} item={item} index={index} limit={limit} onRemove={onRemove} onOpenOrigin={onOpenOrigin} />
        ))}
        <button
          type="button"
          className="composer__tray-slot composer__tray-slot--add"
          onClick={onAdd}
          disabled={full}
          aria-label={t("prompt.attachTitle")}
          title={t("prompt.attachTitle")}
        >
          <span aria-hidden="true">+</span>
        </button>
      </div>
      {overLimit ? (
        <p className="composer__ref-warning" role="alert">
          {t("prompt.refOverProviderLimit", { max: limit, excess: items.length - limit })}
        </p>
      ) : null}
    </div>
  );
}
