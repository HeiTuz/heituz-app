import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  BATCH_OUTPUT_HANDLE,
  PICK_IMAGE_PORT,
  SPLIT_IMAGES_PORT,
  canConnectPortTypes,
  type NodePortType,
  type PortDescriptor,
} from "../../lib/nodeCompatibility";
import { useI18n } from "../../i18n";
import { InfoTip } from "../controls/InfoTip";
import { falNodeLabel } from '../../lib/falModelNodes';
import { CATEGORY_ORDER, groupCommands, type NodeBilling, type NodeCommandGroup } from "../../lib/nodePaletteGroups";
import { usePaidEntryLock } from "../../hooks/useAccountStatus";
import { IS_DEV_UI } from "../../lib/devMode";
import { CANVAS_OVERLAY_SELECTORS, clampMenuElement, menuCanvasOf } from "../../lib/toolbarClamp";

export { CATEGORY_ORDER };

export type NodeCommandCategory = "input" | "generate" | "split" | "transform" | "output";
export type NodePortDefinition = { id: string; type: NodePortType };

export interface NodeCommandDescriptor {
  type: string;
  label: string;
  description: string;
  category: NodeCommandCategory;
  /** Who pays for a generate node; the node list heads it "Generate · Subscription" or "Generate · fal". */
  billing?: NodeBilling;
  keywords: readonly string[];
  inputPorts: readonly NodePortDefinition[];
  outputPorts: readonly NodePortDefinition[];
  createData(): Record<string, unknown>;
}

export interface NodeCommandPaletteProps {
  open: boolean;
  anchor: { clientX: number; clientY: number };
  sourcePort?: PortDescriptor;
  commands: readonly NodeCommandDescriptor[];
  recentCommandTypes?: readonly string[];
  onInsert(command: NodeCommandDescriptor): void;
  onClose(): void;
}

const CATEGORY_LABEL_KEYS: Record<NodeCommandCategory, string> = { input: "nodeStudio.palette.categories.input", generate: "nodeStudio.palette.categories.generate", split: "nodeStudio.palette.categories.split", transform: "nodeStudio.palette.categories.transform", output: "nodeStudio.palette.categories.output" };

/** The heading of a node-list group: the category, or for a generate node who pays for it. */
export function groupTitle(t: ReturnType<typeof useI18n>["t"], group: NodeCommandGroup): string {
  const category = group.category;
  if (!group.billing) return t(CATEGORY_LABEL_KEYS[category]);
  return group.billing === "fal" ? t("nodeStudio.palette.billing.fal") : group.billing === "kie" ? t("nodeStudio.palette.billing.kie") : group.billing === "cloud" ? t("nodeStudio.palette.billing.cloud") : t("nodeStudio.palette.billing.subscription");
}

type Translate = ReturnType<typeof useI18n>["t"];

export function commandText(t: Translate, command: NodeCommandDescriptor, field: "label" | "description") {
  if (command.billing === 'fal' && command.type.startsWith('fal-')) return field === 'label' ? falNodeLabel(t, command.type.slice(4)) : t('nodeStudio.falDescription');
  if (command.type === "image-save") return field === "label" ? t("node.saveImages") : t("node.saveImagesHint");
  if (command.type === "text-save") return field === "label" ? t("node.saveText") : t("node.saveTextHint");
  if (command.type === "image-load") return field === "label" ? t("node.loadImage") : t("node.loadImageHint");
  const key = `nodeStudio.commands.${command.type}.${field}`;
  const translated = t(key);
  return translated === key ? command[field] : translated;
}

function portTypeLabel(t: Translate, type: NodePortType) {
  const key = `nodeStudio.portTypes.${type}`;
  const translated = t(key);
  return translated === key ? type : translated;
}

function score(command: NodeCommandDescriptor, query: string, t: Translate) {
  const value = query.toLocaleLowerCase();
  const label = commandText(t, command, "label").toLocaleLowerCase();
  if (label.startsWith(value)) return 0;
  if (label.includes(value)) return 1;
  if (command.keywords.some((word) => word.toLocaleLowerCase().includes(value))) return 2;
  return commandText(t, command, "description").toLocaleLowerCase().includes(value) ? 3 : -1;
}

/** Whether a command can take the dragged output as its input; exported for the contract test. */
export function acceptsPort(command: NodeCommandDescriptor, sourcePort?: PortDescriptor) {
  if (!sourcePort) return true;
  // A pick node reads a split node's result list and nothing else; that list goes to the save node or a pick node, as no other node.
  if (command.type === "image-pick") return sourcePort.direction === "output" && sourcePort.logicalPortId === SPLIT_IMAGES_PORT;
  // The batch output goes to the save node only, and the save node takes nothing but the batch output (and the one file a pick node hands on).
  const saveSource = sourcePort.handleId === BATCH_OUTPUT_HANDLE || sourcePort.logicalPortId === PICK_IMAGE_PORT;
  if (command.type === "image-save" ? !saveSource : sourcePort.handleId === BATCH_OUTPUT_HANDLE) return false;
  // The text sink takes the sentence of a prompt output only, as canConnectPorts does for its prompt-in handle.
  if (command.type === "text-save" && sourcePort.type !== "prompt") return false;
  // A split node reads one image: an element reference (a list of images) is not offered it, as the connection check would refuse it.
  if (command.type === "image-segment" && sourcePort.type !== "image") return false;
  return sourcePort.direction === "output" && command.inputPorts.some(
    (port) => canConnectPortTypes(sourcePort.type, port.type),
  );
}

export function NodeCommandPalette({ open, anchor, sourcePort, commands, recentCommandTypes = [], onInsert, onClose }: NodeCommandPaletteProps) {
  const { t } = useI18n();
  const paidLock = usePaidEntryLock(Boolean(IS_DEV_UI));
  const betaLocked = paidLock.locked;
  const lockLabel = paidLock.reasonText ?? "";
  const locked = (command: NodeCommandDescriptor) => betaLocked && command.billing === "fal";
  const insert = (command: NodeCommandDescriptor) => { if (!locked(command)) onInsert(command); };
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const filtered = useMemo(() => commands.filter((command) => acceptsPort(command, sourcePort)).map((command) => ({ command, score: score(command, query, t) })).filter((item) => !query || item.score >= 0).sort((a, b) => a.score - b.score || commandText(t, a.command, "label").localeCompare(commandText(t, b.command, "label"))).map((item) => item.command), [commands, query, sourcePort, t]);
  const visible = query ? filtered : [...recentCommandTypes.map((type) => filtered.find((command) => command.type === type)).filter((command): command is NodeCommandDescriptor => Boolean(command)).slice(0, 5), ...filtered.filter((command) => !recentCommandTypes.includes(command.type))];
  const groups = groupCommands(visible);
  const ordered = useMemo(() => groups.flatMap((group) => group.commands), [groups]);

  const sectionRef = useRef<HTMLElement>(null);
  // The list opens at the point it was asked for, which can be anywhere in the window (a drop under the right panel, at the canvas' bottom edge, behind the review bar).
  // Once it is in the DOM its real size is measured and it is moved to where it can be seen: inside the canvas and clear of the panels and bars floating over it. It is
  // measured again when the matches change, since a shorter list can also be a shorter box.
  useLayoutEffect(() => {
    if (!open) return;
    clampMenuElement(sectionRef.current, menuCanvasOf(), document.querySelector(".node-studio-sidebar"), CANVAS_OVERLAY_SELECTORS);
  }, [open, anchor.clientX, anchor.clientY, ordered.length, query]);
  useEffect(() => { if (open) { setQuery(""); setActiveIndex(0); requestAnimationFrame(() => inputRef.current?.focus()); } }, [open]);
  useEffect(() => { setActiveIndex((index) => Math.min(index, Math.max(0, ordered.length - 1))); }, [ordered.length]);
  // The highlight starts on the first row that can be used: a locked row is not the one Enter would take.
  const firstUsable = Math.max(0, ordered.findIndex((command) => !locked(command)));
  useEffect(() => { if (open) setActiveIndex(firstUsable); }, [open, query, firstUsable]);
  if (!open) return null;

  const insertActive = () => { const command = ordered[activeIndex]; if (command) insert(command); };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.key === "Escape") { event.preventDefault(); onClose(); }
    else if (event.key === "ArrowDown") { event.preventDefault(); setActiveIndex((index) => (index + 1) % Math.max(1, ordered.length)); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setActiveIndex((index) => (index - 1 + ordered.length) % Math.max(1, ordered.length)); }
    else if (event.key === "Home") { event.preventDefault(); setActiveIndex(0); }
    else if (event.key === "End") { event.preventDefault(); setActiveIndex(Math.max(0, ordered.length - 1)); }
    else if (event.key === "Enter") { event.preventDefault(); insertActive(); }
    else if (event.key === "Tab" && !event.shiftKey) {
      event.preventDefault();
      const at = Math.max(0, groups.findIndex((group) => group.commands.includes(ordered[activeIndex] as NodeCommandDescriptor)));
      const next = groups.length > 1 ? groups[(at + 1) % groups.length] : undefined;
      if (next?.commands[0]) setActiveIndex(ordered.indexOf(next.commands[0]));
    }
    else if ((event.metaKey || event.ctrlKey) && event.key === "Backspace") { event.preventDefault(); setQuery(""); }
  };
  const sourcePortLabel = sourcePort ? portTypeLabel(t, sourcePort.type) : null;
  return <section ref={sectionRef} className="node-command-palette" style={{ left: anchor.clientX, top: anchor.clientY }} aria-label={t("nodeStudio.palette.ariaLabel")}>
    {sourcePortLabel ? <InfoTip label={sourcePortLabel}>{t("nodeStudio.palette.filter", { portType: sourcePortLabel })}</InfoTip> : null}
    <input ref={inputRef} className="node-command-palette__search" value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={onKeyDown} placeholder={sourcePortLabel ? t("nodeStudio.palette.compatiblePlaceholder", { portType: sourcePortLabel }) : t("nodeStudio.palette.searchPlaceholder")} aria-controls={listId} aria-activedescendant={ordered[activeIndex] ? `${listId}-${ordered[activeIndex].type}` : undefined} />
    {ordered.length === 0 ? <p className="node-command-palette__empty">{sourcePortLabel ? t("nodeStudio.palette.emptyCompatible", { portType: sourcePortLabel }) : t("nodeStudio.palette.emptySearch")}</p> : <div className="node-command-palette__list" id={listId} role="listbox" aria-label={t("nodeStudio.palette.commandsAria")}>{groups.map((group) => <section key={group.id}><h3>{groupTitle(t, group)}</h3>{group.commands.map((command) => { const commandIndex = ordered.indexOf(command); return <button key={command.type} id={`${listId}-${command.type}`} type="button" role="option" disabled={locked(command)} aria-selected={commandIndex === activeIndex} className={commandIndex === activeIndex ? "is-active" : ""} onPointerEnter={() => setActiveIndex(commandIndex)} onClick={() => insert(command)}><span>{commandText(t, command, "label")}</span><small>{locked(command) ? lockLabel : commandText(t, command, "description")}</small></button>; })}</section>)}</div>}
  </section>;
}
