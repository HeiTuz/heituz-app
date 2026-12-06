import { useRef, useState } from "react";
import { useI18n } from "../../i18n";
import { nodeReferenceCopy } from "../../i18n/nodeReference";
import { NodeReferencePicker } from "./NodeReferencePicker";
import type { useNodeReferenceLoad } from "./useNodeReferenceLoad";
import "../../styles/node-reference-picker.css";

export function NodeReferenceLoader({ binding }: { binding: ReturnType<typeof useNodeReferenceLoad> & { hasReferences: boolean; clear(): void; /** The slot takes no photos (a dress holds the other): loading is off, clearing is not. */ blocked?: boolean } }) {
  const { locale, t } = useI18n(), copy = nodeReferenceCopy[locale];
  const input = useRef<HTMLInputElement>(null), [open, setOpen] = useState(false);
  return <div className="node-reference-loader nodrag nokey" onDoubleClick={event => event.stopPropagation()}>
    <p>{binding.busy ? copy.loading : copy.drop}</p><small>{copy.hint}</small>
    <div className="node-reference-loader__actions">
      <button type="button" className="btn" disabled={binding.disabled || !!binding.blocked} onClick={() => input.current?.click()}>{copy.files}</button>
      <button type="button" className="btn" disabled={binding.disabled || !!binding.blocked} onClick={() => setOpen(true)}>{copy.library}</button>
      <button type="button" className="btn" disabled={binding.disabled || !binding.hasReferences} onClick={binding.clear}>{t("nodeStudio.elementNode.clearReferences")}</button>
    </div>
    <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" multiple hidden aria-label={copy.files}
      onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ""; if (files.length) binding.loadFiles(files); }} />
    {binding.error ? <p role="alert">{binding.error}</p> : null}
    {open ? <NodeReferencePicker disabled={binding.disabled || !!binding.blocked} onClose={() => { binding.cancel(); setOpen(false); }} onChoose={binding.loadChoice} /> : null}
  </div>;
}
