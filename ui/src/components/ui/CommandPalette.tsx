import { useEffect, useMemo, useState, type ReactNode } from "react";
import "../../styles/ui-actions.css";

/**
 * The command palette (Cmd/Ctrl+K), a searchable dialog over a list of commands. The astryx CommandPalette is loaded the first time the palette is
 * opened, with a dynamic import, so the code and its dialog cost nothing for a session that never opens it (plan v2 correction 1). Until then, and
 * on the server, this renders nothing. If the chunk cannot be loaded (the app was updated underneath the page) the palette closes again.
 * - `items` are the commands. `group` sorts them under a heading, `keywords` are extra words the search matches, `hint` is drawn at the row's end
 *   (usually a `Kbd`). A command with `disabled` is left out of the list.
 * - Choosing a row calls its `onSelect` and closes the palette (`onOpenChange(false)`); Esc and a click outside close it too.
 * - `label` names the dialog (aria-label); `placeholder` is the search field's.
 * The caller owns the shortcut (the 801px-and-up rule and the key handler) and `isOpen`.
 */
export interface CommandItem {
  id: string;
  label: string;
  group?: string;
  keywords?: ReadonlyArray<string>;
  hint?: ReactNode;
  disabled?: boolean;
  onSelect: () => void;
}

export interface CommandPaletteProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  items: ReadonlyArray<CommandItem>;
  label: string;
  placeholder?: string;
  emptySearchText?: ReactNode;
  width?: number | string;
}

type Astryx = typeof import("@astryxdesign/core/CommandPalette");
let loading: Promise<Astryx> | null = null;
const loadAstryx = (): Promise<Astryx> => (loading ??= import("@astryxdesign/core/CommandPalette").catch((error: unknown) => { loading = null; throw error; }));

interface Entry { id: string; label: string; action?: ReactNode; auxiliaryData: { group?: string; keywords: string } }

export function CommandPalette(props: CommandPaletteProps) {
  const { isOpen, onOpenChange } = props;
  const [astryx, setAstryx] = useState<Astryx | null>(null);
  useEffect(() => {
    if (!isOpen || astryx) return undefined;
    let live = true;
    loadAstryx().then((module) => { if (live) setAstryx(module); }, () => { if (live) onOpenChange(false); });
    return () => { live = false; };
  }, [isOpen, astryx, onOpenChange]);
  return astryx ? <Palette astryx={astryx} {...props} /> : null;
}

function Palette({ astryx, items, label, placeholder, emptySearchText, width, isOpen, onOpenChange }: CommandPaletteProps & { astryx: Astryx }) {
  const entries = useMemo<Entry[]>(() => items.filter((item) => !item.disabled).map((item) => ({
    id: item.id, label: item.label, action: item.hint, auxiliaryData: { group: item.group, keywords: (item.keywords ?? []).join(" ").toLowerCase() },
  })), [items]);
  const searchSource = useMemo(() => ({
    bootstrap: () => entries,
    search: (query: string) => {
      const needle = query.toLowerCase().trim();
      return needle === "" ? entries : entries.filter((entry) => entry.label.toLowerCase().includes(needle) || entry.auxiliaryData.keywords.includes(needle));
    },
  }), [entries]);
  const { CommandPalette: Dialog, CommandPaletteInput: Input } = astryx;
  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      label={label}
      width={width}
      searchSource={searchSource}
      input={<Input placeholder={placeholder} label={label} />}
      emptySearchText={emptySearchText}
      onValueChange={(id) => items.find((item) => item.id === id)?.onSelect()}
      renderItem={(entry) => {
        const item = entry as Entry;
        return <span className="ui-command-item"><span className="ui-command-item__label">{item.label}</span>{item.action}</span>;
      }}
    />
  );
}
