import { useMemo, useRef, useState, type ChangeEvent } from "react";
import { useI18n } from "../../i18n";
import { askConfirm } from "../../lib/confirmQueue";
import { deleteTemplateDialog } from "../../lib/manageDialogModel";
import { MenuIcon } from "../icons/MenuIcons";

/** `builtin`: a template the app itself carries (the create form's workflow). `seed`: the older example graphs the server lists. */
export type NodeTemplateSource = "builtin" | "seed" | "user";

export interface NodeTemplateSummary {
  id: string;
  name: string;
  description: string;
  source: NodeTemplateSource;
  legacy?: boolean;
  tags: readonly string[];
  nodeCount: number;
  terminalCount: number;
  /** Cover image under /generated/; absent when the template's graph has no servable result image. */
  thumbnail?: string;
  /** Why this card cannot be copied right now. The card stays on screen, disabled, with the reason inside the dialog. */
  unavailable?: string;
  preview?: readonly { id: string; x: number; y: number; label?: string }[];
}

export interface NodeTemplatePickerProps {
  templates: readonly NodeTemplateSummary[];
  loading?: boolean;
  error?: string | null;
  onCopy(template: NodeTemplateSummary): void | Promise<void>;
  onClose(): void;
  onRetry?(): void;
  onRename?(template: NodeTemplateSummary): void;
  onDelete?(template: NodeTemplateSummary): void;
  onExport?(template: NodeTemplateSummary): void;
  onImport?(file: File): void;
  /** Shown next to the import action; never replaces the template list. */
  importError?: string | null;
  /** Save the current canvas graph as a user template. */
  onSaveCurrent?(): void;
  /** Disabled while the canvas has no nodes (nothing to save). */
  saveDisabled?: boolean;
}

/** A card matches the search by name, description or tag: the description is what tells two similar graphs apart. */
export function matches(template: NodeTemplateSummary, query: string) {
  const value = query.toLocaleLowerCase();
  return [template.name, template.description, ...template.tags].some((part) => part.toLocaleLowerCase().includes(value));
}

/** One literal t() call per known node kind or type so the dictionary contract sees every key; an unknown label shows as sent. */
function previewLabel(t: (key: string) => string, label: string | undefined): string | undefined {
  switch (label) {
    case "reference": case "element-reference": return t("nodeStudio.templates.previewKind.reference");
    case "prompt": case "text-input": return t("nodeStudio.templates.previewKind.text");
    case "generator": return t("nodeStudio.templates.previewKind.generator");
    case "result": return t("nodeStudio.templates.previewKind.result");
    case "style": return t("nodeStudio.templates.previewKind.style");
    case "element": return t("nodeStudio.templates.previewKind.element");
    case "edit": return t("nodeStudio.templates.previewKind.edit");
    case "video": return t("nodeStudio.templates.previewKind.video");
    case "mpw": return t("nodeStudio.templates.previewKind.mpw");
    case "image-save": return t("nodeStudio.templates.previewKind.save");
    case "text-save": return t("nodeStudio.templates.previewKind.textSave");
    case "video-generate": return t("nodeStudio.templates.previewKind.video");
    default: return label;
  }
}

function MiniGraph({ template }: { template: NodeTemplateSummary }) {
  const { t } = useI18n();
  const nodes = template.preview ?? [];
  // A saved template's cover replaces the mini-graph until the image fails to load; then the graph comes back.
  const [coverFailed, setCoverFailed] = useState(false);
  const showCover = template.thumbnail !== undefined && !coverFailed;
  return (
    <div className="node-template-picker__preview" aria-label={t("nodeStudio.templates.previewAria", { name: template.name })}>
      {showCover ? (
        <span className="node-template-picker__cover">
          <img src={template.thumbnail} alt={t("nodeStudio.templates.coverAlt", { name: template.name })} loading="lazy" onError={() => setCoverFailed(true)} />
        </span>
      ) : nodes.length ? nodes.map((node) => (
        <span key={node.id} className="node-template-picker__preview-node" style={{ left: `${node.x}%`, top: `${node.y}%` }}>
          {previewLabel(t, node.label)}
        </span>
      )) : <span className="node-template-picker__preview-empty">{t(template.nodeCount === 1 ? "nodeStudio.templates.nodeCountOne" : "nodeStudio.templates.nodeCount", { count: template.nodeCount })}</span>}
    </div>
  );
}

function TemplateCard({ template, selected, onSelect, onOpen, onRename, onDelete, onExport }: {
  template: NodeTemplateSummary;
  selected: boolean;
  onSelect(): void;
  onOpen(): void;
  onRename?: () => void;
  onDelete?: () => void;
  onExport?: () => void;
}) {
  const { t } = useI18n();
  const userActions = template.source === "user" && (onRename || onDelete);
  return (
    <article className={`node-template-picker__card${selected ? " is-selected" : ""}`}>
      {/* One click selects (the footer's copy button follows); a double click or Enter opens this card right away. */}
      <button type="button" className="node-template-picker__card-main" onClick={onSelect} onDoubleClick={onOpen} onKeyDown={(event) => {
        if (event.key === "Enter") { event.preventDefault(); onSelect(); onOpen(); }
      }} aria-pressed={selected} disabled={template.unavailable !== undefined}>
        <MiniGraph template={template} />
        <span className="node-template-picker__card-copy">
          <strong>{template.name}{template.source === "seed" && template.legacy !== false ? <em className="node-template-picker__badge">{t("nodeStudio.templates.legacyBadge")}</em> : null}</strong>
          <span>{template.description}</span>
          <small>{t(template.nodeCount === 1 ? "nodeStudio.templates.nodeCountOne" : "nodeStudio.templates.nodeCount", { count: template.nodeCount })} · {t(template.terminalCount === 1 ? "nodeStudio.templates.outputCountOne" : "nodeStudio.templates.outputCount", { count: template.terminalCount })}</small>
        </span>
      </button>
      {template.unavailable !== undefined ? <p className="node-template-picker__unavailable">{template.unavailable}</p> : null}
      <div className="node-template-picker__tags">{template.tags.map((tag) => <span key={tag}>{tag}</span>)}</div>
      {/* Starter templates export too: carrying one to another machine and editing it there is a real use. */}
      {onExport || userActions ? <div className="node-template-picker__card-actions">
        {onExport ? <button type="button" onClick={onExport}>{t("nodeStudio.templates.export")}</button> : null}
        {template.source === "user" && onRename ? <button type="button" onClick={onRename}>{t("nodeStudio.templates.rename")}</button> : null}
        {template.source === "user" && onDelete ? <button type="button" onClick={onDelete}>{t("nodeStudio.templates.delete")}</button> : null}
      </div> : null}
    </article>
  );
}

export function NodeTemplatePicker({ templates, loading = false, error = null, onCopy, onClose, onRetry, onRename, onDelete, onExport, onImport, importError = null, onSaveCurrent, saveDisabled = false }: NodeTemplatePickerProps) {
  const { t } = useI18n();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const filtered = useMemo(() => templates.filter((template) => matches(template, query)), [query, templates]);
  const selected = filtered.find((template) => template.id === selectedId) ?? null;
  const builtIn = filtered.filter((template) => template.source === "builtin");
  const seed = filtered.filter((template) => template.source === "seed");
  const user = filtered.filter((template) => template.source === "user");

  const confirmCopy = () => { if (selected) void onCopy(selected); };
  // Opening from the card itself selects it first so the copy button and the selection ring agree with what was opened.
  const open = (template: NodeTemplateSummary) => { setSelectedId(template.id); void onCopy(template); };
  const pickFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Reset so choosing the same file again still fires change.
    event.target.value = "";
    if (file) onImport?.(file);
  };
  const exportAction = (template: NodeTemplateSummary) => onExport ? () => onExport(template) : undefined;
  const remove = async (template: NodeTemplateSummary) => { if (await askConfirm(deleteTemplateDialog(template.name))) onDelete?.(template); };

  return <section className="node-template-picker">
    <header><div><p className="node-template-picker__eyebrow">{t("nodeStudio.name")}</p><h2 id="node-template-picker-title">{t("nodeStudio.templates.title")}</h2></div><button type="button" aria-label={t("nodeStudio.templates.close")} onClick={onClose}><MenuIcon name="close" /></button></header>
    <label className="node-template-picker__search"><span>{t("nodeStudio.templates.searchLabel")}</span><input autoFocus data-modal-initial-focus value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("nodeStudio.templates.searchPlaceholder")} /></label>
    {loading ? <p className="node-template-picker__state" role="status">{t("nodeStudio.templates.loading")}</p> : null}
    {error ? <div className="node-template-picker__state is-error" role="alert"><p>{error}</p>{onRetry ? <button type="button" onClick={onRetry}>{t("gallery.retry")}</button> : null}</div> : null}
    {!loading && !error && filtered.length === 0 ? <p className="node-template-picker__state">{t("nodeStudio.templates.empty", { query })}</p> : null}
    {/* An error is told above the list and never replaces it: the built-in card needs no server. */}
    {!loading ? <div className="node-template-picker__sections">
      {builtIn.length ? <section><h3>{t("nodeStudio.templates.builtIn")}</h3><div className="node-template-picker__grid">{builtIn.map((template) => <TemplateCard key={template.id} template={template} selected={template.id === selectedId} onSelect={() => setSelectedId(template.id)} onOpen={() => open(template)} />)}</div></section> : null}
      {user.length ? <section><h3>{t("nodeStudio.templates.yours")}</h3><div className="node-template-picker__grid">{user.map((template) => <TemplateCard key={template.id} template={template} selected={template.id === selectedId} onSelect={() => setSelectedId(template.id)} onOpen={() => open(template)} onRename={onRename ? () => onRename(template) : undefined} onDelete={onDelete ? () => void remove(template) : undefined} onExport={exportAction(template)} />)}</div></section> : null}
      {seed.length ? <section><h3>{t("nodeStudio.templates.starter")}</h3><div className="node-template-picker__grid">{seed.map((template) => <TemplateCard key={template.id} template={template} selected={template.id === selectedId} onSelect={() => setSelectedId(template.id)} onOpen={() => open(template)} onExport={exportAction(template)} />)}</div></section> : null}
    </div> : null}
    {importError ? <p className="node-template-picker__state is-error" role="alert">{importError}</p> : null}
    <footer>
      <div className="node-template-picker__label-line">
        {onImport ? <>
          <button type="button" title={t("nodeStudio.templates.importHint")} onClick={() => fileRef.current?.click()}>{t("nodeStudio.templates.import")}</button>
          <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={pickFile} aria-label={t("nodeStudio.templates.import")} />
        </> : null}
        {onSaveCurrent ? <button type="button" disabled={saveDisabled} title={saveDisabled ? t("nodeStudio.templates.saveCurrentEmpty") : undefined} onClick={onSaveCurrent}>{t("nodeStudio.templates.saveCurrent")}</button> : null}
      </div>
      <button type="button" onClick={onClose}>{t("nodeStudio.templates.cancel")}</button><button type="button" className="node-template-picker__copy" disabled={!selected || loading} onClick={confirmCopy}>{t("nodeStudio.templates.copy")}</button>
    </footer>
  </section>;
}
