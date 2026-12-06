export type ElementMentionKind = "character" | "product" | "style" | "scene" | "reference";
import { PhosphorIcon, type PhosphorName } from "./icons/PhosphorIcon";

export interface ElementMentionChipProps {
  elementId: string;
  name: string;
  kind?: ElementMentionKind;
  thumbnail?: string;
  missing?: boolean;
  ariaLabel: string;
  unavailableLabel: string;
  removeLabel: string;
  onRemove(elementId: string): void;
  onOpen?(elementId: string): void;
}

function KindIcon({ kind = "character" }: { kind?: ElementMentionKind }) {
  const icons: Record<ElementMentionKind, PhosphorName> = { character: "user", product: "package", style: "palette", scene: "image", reference: "image-square" };
  return <PhosphorIcon name={icons[kind]} size={16} className="element-mention-chip__kind" />;
}

export function ElementMentionChip({ elementId, name, kind, thumbnail, missing, ariaLabel, unavailableLabel, removeLabel, onRemove, onOpen }: ElementMentionChipProps) {
  return (
    <span className={`element-mention-chip${missing ? " is-missing" : ""}`} data-element-id={elementId}>
      <button type="button" className="element-mention-chip__body" onClick={() => onOpen?.(elementId)} aria-label={ariaLabel}>
        {thumbnail ? <img className="element-mention-chip__thumbnail" src={thumbnail} alt="" /> : <span className="element-mention-chip__thumbnail is-empty" aria-hidden="true" />}
        {missing ? <span className="element-mention-chip__warning" aria-label={unavailableLabel}>!</span> : <KindIcon kind={kind} />}
        <span className="element-mention-chip__name">{name}</span>
      </button>
      <button type="button" className="element-mention-chip__remove" onClick={() => onRemove(elementId)} aria-label={removeLabel}>
        <PhosphorIcon name="x" size={16} />
      </button>
    </span>
  );
}
