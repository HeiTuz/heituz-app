import { MenuIcon, PhosphorIcon } from "../icons/MenuIcons";
import { CheckIcon } from "../controls/CheckIcon";

export function HandIcon() {
  return <PhosphorIcon name="hand" className="canvas-toolbar__icon" />;
}

export function PenIcon() {
  return <PhosphorIcon name="eyedropper" className="canvas-toolbar__icon" />;
}

export function BoxIcon() {
  return <PhosphorIcon name="square" className="canvas-toolbar__icon" />;
}

export function ArrowIcon() {
  return <PhosphorIcon name="arrows-out" className="canvas-toolbar__icon" />;
}

export function MemoIcon() {
  return <PhosphorIcon name="note" className="canvas-toolbar__icon" />;
}

export function EraserIcon() {
  return <PhosphorIcon name="selection-foreground" className="canvas-toolbar__icon" />;
}

export function ChevronUpIcon() {
  return <PhosphorIcon name="caret-up" className="canvas-toolbar__icon canvas-toolbar__icon--small" />;
}

export function ApplyIcon() {
  return <CheckIcon className="canvas-toolbar__icon" size={18} />;
}

export function TrashIcon() {
  return <MenuIcon name="trash" className="canvas-toolbar__icon" />;
}

export function UndoIcon() {
  return <PhosphorIcon name="arrow-counter-clockwise" className="canvas-toolbar__icon" />;
}

export function RedoIcon() {
  return <PhosphorIcon name="arrow-clockwise" className="canvas-toolbar__icon" />;
}

export function MaskIcon() {
  return <PhosphorIcon name="selection" className="canvas-toolbar__icon" />;
}

export function TransparencyIcon() {
  return (
    <svg className="canvas-toolbar__icon" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="4" y="4" width="16" height="16" rx="2" fill="none" />
      <path d="M4 8h4V4M12 4v4h4v4h4M4 12h4v4H4M12 12v4h-4M12 20v-4h4v4M20 16h-4" opacity="0.55" />
    </svg>
  );
}
