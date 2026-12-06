import { useState } from "react";
import { useI18n } from "../../i18n";
import type { MyPhoto } from "../../lib/myPhotos";
import { PhosphorIcon } from "../icons/PhosphorIcon";
import { FavoriteStarIcon } from "../controls/FavoriteStarIcon";
import { PromptBuilderConfirmDialog } from "../prompt-builder/PromptBuilderStructuredCard";

interface StylesPhotoRowProps {
  readonly photos: readonly MyPhoto[];
  readonly selectedId: string | null;
  readonly defaultId: string | null;
  readonly managing: boolean;
  readonly adding: boolean;
  readonly candidatesStatus: "idle" | "loading" | "ready" | "failed";
  /** A run is going: the photos it reads from stay put until it ends. */
  readonly locked: boolean;
  readonly onSelect: (id: string) => void;
  readonly onAdd: (file: File) => void;
  readonly onSetDefault: (id: string) => void;
  /** Photos of the same person sent with the picked one (A6). */
  readonly companionIds: readonly string[];
  readonly onToggleCompanion: (id: string) => void;
  /** What the row says under it about the photos sent together, or nothing. */
  readonly note: string | null;
  readonly onRemove: (id: string) => void;
  readonly onToggleManage: () => void;
}

function IconPlus() {
  return <PhosphorIcon name="plus" size={22} />;
}

function IconPin({ filled }: { readonly filled: boolean }) {
  return <FavoriteStarIcon size={14} weight={filled ? "bold" : "regular"} />;
}

/** Two heads: "the same person, sent together". */
function IconTogether() {
  return <PhosphorIcon name="users-three" size={14} />;
}

export const PHOTO_INPUT_ID = "styles-photo-input";

/** Opens the system photo picker behind the one hidden input, from any button on the screen. */
export function openPhotoPicker(): void {
  document.getElementById(PHOTO_INPUT_ID)?.click();
}

function MyPhotoPicker({ inputId, onAdd }: { readonly inputId: string; readonly onAdd: (file: File) => void }) {
  return (
    <input
      id={inputId}
      className="styles-studio__file"
      type="file"
      accept="image/png,image/jpeg,image/webp"
      tabIndex={-1}
      aria-hidden="true"
      onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file) onAdd(file);
      }}
    />
  );
}

function PhotoTile({ photo, index, props }: { readonly photo: MyPhoto; readonly index: number; readonly props: StylesPhotoRowProps }) {
  const { t } = useI18n();
  const isDefault = props.defaultId === photo.id;
  const together = props.companionIds.includes(photo.id);
  const label = isDefault ? t("styles.photoDefaultAlt", { n: index + 1 }) : t("styles.photoAlt", { n: index + 1 });
  return (
    <li className="styles-studio__photo-item">
      <button
        type="button"
        className={`styles-studio__photo${props.selectedId === photo.id ? " is-selected" : ""}`}
        aria-pressed={props.selectedId === photo.id}
        aria-label={label}
        disabled={props.locked}
        onClick={() => props.onSelect(photo.id)}
      >
        <img src={photo.url} alt="" draggable={false} />
        {isDefault ? <span className="styles-studio__photo-badge"><IconPin filled /></span> : null}
        {together ? <span className="styles-studio__photo-badge styles-studio__photo-badge--together"><IconTogether /></span> : null}
      </button>
      {props.managing ? (
        <span className="styles-studio__photo-tools">
          <button type="button" className="styles-studio__tool" aria-pressed={isDefault} aria-label={t("styles.setDefaultN", { n: index + 1 })} title={t("styles.setDefaultN", { n: index + 1 })} onClick={() => props.onSetDefault(photo.id)}>
            <IconPin filled={isDefault} />
          </button>
          <button type="button" className="styles-studio__tool" aria-pressed={together} disabled={props.locked} aria-label={t("styles.togetherN", { n: index + 1 })} title={t("styles.togetherN", { n: index + 1 })} onClick={() => props.onToggleCompanion(photo.id)}>
            <IconTogether />
          </button>
          <button type="button" className="styles-studio__tool" disabled={props.locked} aria-label={t("styles.removePhotoN", { n: index + 1 })} title={t("styles.removePhotoN", { n: index + 1 })} onClick={() => props.onRemove(photo.id)}>
            ×
          </button>
        </span>
      ) : null}
    </li>
  );
}

export function StylesPhotoRow(props: StylesPhotoRowProps) {
  const { t } = useI18n();
  const [removingId, setRemovingId] = useState<string | null>(null);
  return (
    <section className="styles-studio__row" aria-labelledby="styles-photos-title">
      <div className="styles-studio__row-head">
        <h2 id="styles-photos-title">{t("styles.myPhotos")}</h2>
        {props.photos.length ? (
          <button type="button" className="styles-studio__text-btn" onClick={props.onToggleManage}>
            {props.managing ? t("styles.manageDone") : t("styles.manage")}
          </button>
        ) : null}
      </div>
      <ul className="styles-studio__photos">
        <li className="styles-studio__photo-item">
          <button type="button" className="styles-studio__photo styles-studio__photo--add" aria-busy={props.adding} disabled={props.adding || props.locked} aria-label={t("styles.addPhoto")} title={t("styles.addPhoto")} onClick={openPhotoPicker}>
            <IconPlus />
          </button>
        </li>
        {props.photos.map((photo, index) => <PhotoTile key={photo.id} photo={photo} index={index} props={{ ...props, onRemove: setRemovingId }} />)}
      </ul>
      {props.note ? <p className="styles-studio__note" role="status">{props.note}</p> : null}
      {props.candidatesStatus === "loading" ? <p className="styles-studio__note" role="status">{t("styles.candidatesLoading")}</p> : null}
      {props.candidatesStatus === "failed" ? <p className="styles-studio__error" role="status">{t("styles.candidatesLoadFailed")}</p> : null}
      <MyPhotoPicker inputId={PHOTO_INPUT_ID} onAdd={props.onAdd} />
      {removingId ? <PromptBuilderConfirmDialog
        title={t("styles.removePhotoTitle")} body={t("styles.removePhotoBody")}
        confirmLabel={t("styles.removePhotoConfirm")} onCancel={() => setRemovingId(null)}
        onConfirm={() => { if (!props.locked) props.onRemove(removingId); setRemovingId(null); }}
      /> : null}
    </section>
  );
}
