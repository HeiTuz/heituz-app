import { useMemo, useState, type DragEvent } from "react";
import { useI18n } from "../../i18n";
import { NODE_COMMAND_MIME } from "../../lib/nodeStudioGraph";
import { groupCommands } from "../../lib/nodePaletteGroups";
import { commandText, groupTitle, type NodeCommandDescriptor } from "./NodeCommandPalette";

type Translate = ReturnType<typeof useI18n>["t"];

function matchesQuery(t: Translate, command: NodeCommandDescriptor, query: string): boolean {
  const value = query.trim().toLocaleLowerCase();
  if (!value) return true;
  return [commandText(t, command, "label"), commandText(t, command, "description"), ...command.keywords].some((part) => part.toLocaleLowerCase().includes(value));
}

/** A library entry is dragged as its command type; the canvas drop turns it into a node where it lands. */
function onDragStart(event: DragEvent<HTMLElement>, command: NodeCommandDescriptor): void {
  event.dataTransfer.effectAllowed = "copy";
  event.dataTransfer.setData(NODE_COMMAND_MIME, command.type);
}

export interface NodeLibraryPanelProps {
  commands: readonly NodeCommandDescriptor[];
  disabled: boolean;
  onAddCommand(type: string): void;
}

export function NodeLibraryPanel({ commands, disabled, onAddCommand }: NodeLibraryPanelProps) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const shown = useMemo(() => commands.filter((command) => matchesQuery(t, command, query)), [commands, query, t]);
  return <section aria-labelledby="node-studio-all-nodes">
    <h3 id="node-studio-all-nodes" className="node-studio-sidebar__heading">{t("nodeStudio.sidebar.node.allNodes")}</h3>
    <input className="node-command-palette__search" type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("nodeStudio.palette.searchPlaceholder")} aria-label={t("nodeStudio.palette.searchPlaceholder")} />
    <p className="node-studio-sidebar__drag-hint">{t("nodeStudio.sidebar.node.dragHint")}</p>
    {shown.length === 0 ? <p className="node-command-palette__empty">{t("nodeStudio.palette.emptySearch")}</p> : <div className="node-command-palette__list">
      {groupCommands(shown).map((group) => <section key={group.id}><h4>{groupTitle(t, group)}</h4>
        {group.commands.map((command) => { return <button key={command.type} type="button" draggable={!disabled} disabled={disabled} onDragStart={(event) => onDragStart(event, command)} onClick={() => onAddCommand(command.type)}>
          <span>{commandText(t, command, "label")}</span><small>{commandText(t, command, "description")}</small>
        </button>; })}
      </section>)}
    </div>}
  </section>;
}
