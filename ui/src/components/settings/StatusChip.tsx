import { StatusMark, type StatusNoteProps } from "../ui";

type Data = Readonly<Record<`data-${string}`, string | undefined>>;

/**
 * A state in one line (connected, expired, checking): the tone's icon, the state's own word and the line the tone draws, from `ui/StatusMark`.
 * It stands in for the old coloured `provider-chip`, so it keeps the live region (`live="polite"`) and the `data-*` marks that chip carried.
 */
export function StatusChip({ tone, label, className, data }: { tone: StatusNoteProps["tone"]; label: string; className?: string; data?: Data }) {
  return <StatusMark tone={tone} label={label} className={className} live="polite" {...data} />;
}
