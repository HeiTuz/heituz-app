import { useState } from "react";
import { useI18n } from "../../i18n";
import { billingFactLabel } from "../../lib/capabilityFacts";
import type { RestoreRow, RestoreRowId, SkipReason } from "../../lib/restoreModel";
import { Button, Modal, StatusNote } from "../ui";
import "../../styles/ui-dialogs.css";
import { addRestoredResultAsReference, applySettingsRestore, closeSettingsRestore, useRestoreStore, type PendingRestore } from "../../store/settingsRestore";

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/** One literal key per reason, so the dictionary contract can see every key this uses. */
function reasonText(t: Translate, reason: SkipReason): string {
  switch (reason) {
    case "unavailableLane": return t("restore.reason.unavailableLane");
    case "unknownModel": return t("restore.reason.unknownModel");
    case "uploadDigestOnly": return t("restore.reason.uploadDigestOnly");
    case "unknownValue": return t("restore.reason.unknownValue");
    case "referenceGone": return t("restore.reason.referenceGone");
  }
}

function RowView({ row, checked, onToggle }: { row: RestoreRow; checked: boolean; onToggle: (id: RestoreRowId) => void }) {
  const { t } = useI18n();
  const name = `restore-${row.id}`;
  return (
    <tr className="restore-table__row" data-same={row.same ? "true" : "false"}>
      <td className="restore-table__check">
        {row.same ? <span aria-hidden="true">·</span> : <input id={name} type="checkbox" checked={checked} onChange={() => onToggle(row.id)} />}
      </td>
      <th scope="row"><label htmlFor={row.same ? undefined : name}>{row.label}</label></th>
      <td className="restore-table__current" data-label={t("restore.col.current")}>{row.current}</td>
      <td className="restore-table__recorded" data-label={t("restore.col.recorded")}>
        {row.same ? <span className="restore-table__same">{t("restore.same")}</span> : row.recorded}
        {row.billing ? <span className="capability-chip" data-billing={row.billing}>{billingFactLabel(t, row.billing)}</span> : null}
      </td>
    </tr>
  );
}

/**
 * "Restore settings" from a result: what the form holds now next to what the result recorded, the parts that can be put back
 * ticked, and the parts that cannot listed with why. Applying changes only the form; nothing is submitted.
 */
export function SettingsRestoreDialog() {
  const pending = useRestoreStore((state) => state.pending);
  return pending ? <RestoreBody key={pending.item.filename ?? pending.item.image} pending={pending} /> : null;
}

function RestoreBody({ pending }: { pending: PendingRestore }) {
  const { t } = useI18n();
  const { model, item, source } = pending;
  const [choice, setChoice] = useState<ReadonlySet<RestoreRowId>>(() => new Set(model.rows.filter((row) => row.checked && !row.same).map((row) => row.id)));
  const toggle = (id: RestoreRowId) => {
    const next = new Set(choice);
    if (!next.delete(id)) next.add(id);
    setChoice(next);
  };
  // The restore changes the form only when it is answered: Escape cancels it, a press on the scrim does not.
  return (
    <Modal open labelledBy="settings-restore-title" size="xl" purpose="form" onClose={() => closeSettingsRestore()}>
      <div className="ui-dialog settings-restore">
        <h2 id="settings-restore-title" className="ui-dialog__title">
          {t("restore.title")} · {t(source.kind === "run" ? "restore.fromRun" : "restore.fromMetadata")}
        </h2>
        <div className="ui-dialog__body ui-dialog__body--scroll settings-restore__body">
          <div className="settings-restore__preview">
            <img src={item.thumb || item.url || item.image} alt={t("restore.previewAlt")} />
            <table className="restore-table">
              <thead><tr><th scope="col"><span className="sr-only">{t("restore.col.apply")}</span></th><th scope="col">{t("restore.col.part")}</th><th scope="col">{t("restore.col.current")}</th><th scope="col">{t("restore.col.recorded")}</th></tr></thead>
              <tbody>{model.rows.map((row) => <RowView key={row.id} row={row} checked={choice.has(row.id)} onToggle={toggle} />)}</tbody>
            </table>
          </div>
          {model.usesCredits ? <StatusNote tone="info" className="settings-restore__credits">{t("form.creditsHint")}</StatusNote> : null}
          {model.skipped.length > 0 ? (
            <section className="settings-restore__skipped" aria-label={t("restore.skipped")}>
              <h4>{t("restore.skipped")}</h4>
              <ul>{model.skipped.map((part) => <li key={`${part.id}:${part.reason}`}>{part.label} {part.detail} — {reasonText(t, part.reason)}</li>)}</ul>
            </section>
          ) : null}
        </div>
        <div className="ui-dialog__actions">
          <Button onClick={closeSettingsRestore} data-modal-initial-focus>{t("common.cancel")}</Button>
          <Button onClick={() => void addRestoredResultAsReference()}>{t("restore.referenceOnly")}</Button>
          <Button variant="primary" disabled={choice.size === 0} onClick={() => void applySettingsRestore(choice)}>{t("restore.apply")}</Button>
        </div>
      </div>
    </Modal>
  );
}
