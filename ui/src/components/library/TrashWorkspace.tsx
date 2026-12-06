import { useCallback, useEffect, useState } from "react";
import { useI18n } from "../../i18n";
import { emptyTrash, listTrash, purgeTrashItem, restoreTrashItem, trashFileUrl, type TrashItem } from "../../lib/api-trash";
import { askConfirm } from "../../lib/confirmQueue";
import { emptyTrashDialog, purgeTrashDialog } from "../../lib/manageDialogModel";
import { refreshHistoryFromServer, refreshRestoredHistory } from "../../store/storeHistoryRefresh";
import { useAppStore } from "../../store/useAppStore";
import { Button, EmptyState } from "../ui";
import { LibraryShell } from "./LibraryShell";

const nameOf = (item: TrashItem): string => item.kind === "image" ? item.filename.split("/").pop() ?? item.filename : item.title;

/** What was deleted in the app: images and workflows stay here, to bring back or to remove for good. */
export function TrashWorkspace() {
  const { t, locale } = useI18n();
  const showToast = useAppStore((s) => s.showToast);
  const [items, setItems] = useState<TrashItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    setFailed(false);
    listTrash().then((answer) => setItems(answer.items), () => setFailed(true));
  }, []);
  useEffect(load, [load]);
  const act = async (run: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try { await run(); showToast(done); }
    catch { showToast(t("trash.actionFailed"), true); }
    finally { setBusy(false); load(); }
  };
  const restore = (item: TrashItem) => void act(async () => {
    await restoreTrashItem(item.trashId);
    if (item.kind === "image") await refreshRestoredHistory(item.filename, useAppStore.setState);
    else {
      await refreshHistoryFromServer(useAppStore.setState, useAppStore.getState);
      // A restored workflow comes back under a new id, so the session list has to be read again.
      await useAppStore.getState().loadSessions();
    }
  }, t("trash.restored"));
  const purge = async (item: TrashItem) => {
    if (await askConfirm(purgeTrashDialog(nameOf(item)))) void act(() => purgeTrashItem(item.trashId), t("trash.purged"));
  };
  const clear = async () => {
    if (await askConfirm(emptyTrashDialog())) void act(emptyTrash, t("trash.emptied"));
  };
  const when = (at: number) => new Date(at).toLocaleString(locale);
  return (
    <LibraryShell nav={<p className="trash__note">{t("trash.note")}</p>}>
      <div className="trash">
        <header className="trash__head">
          <h2>{t("trash.title")}</h2>
          {items?.length ? <Button disabled={busy} onClick={() => void clear()}>{t("trash.emptyAction")}</Button> : null}
        </header>
        {failed ? <div className="library-empty" role="alert"><EmptyState compact title={t("trash.loadFailed")} headingLevel={2} actions={<Button onClick={load}>{t("gallery.retry")}</Button>} /></div> : null}
        {!failed && items === null ? <div className="library-empty" role="status"><EmptyState compact title={t("trash.loading")} headingLevel={2} /></div> : null}
        {items?.length === 0 ? <div className="library-empty"><EmptyState compact title={t("trash.empty")} headingLevel={2} /></div> : null}
        {items?.length ? (
          <ul className="trash__list">
            {items.map((item) => (
              <li key={item.trashId} className="trash__row" data-trash-kind={item.kind}>
                {item.kind === "image" ? <img className="trash__thumb" src={trashFileUrl(item.trashId)} alt="" loading="lazy" /> : <span className="trash__thumb trash__thumb--flow" aria-hidden="true" />}
                <div className="trash__copy">
                  <strong>{nameOf(item)}</strong>
                  <small>{item.kind === "session" ? `${t("trash.workflow")} · ${t("trash.nodeCount", { n: item.nodeCount })} · ` : ""}{t("trash.deletedAt", { when: when(item.deletedAt) })}</small>
                </div>
                <div className="trash__actions">
                  <Button size="sm" disabled={busy} onClick={() => restore(item)}>{t("trash.restore")}</Button>
                  <Button size="sm" disabled={busy} onClick={() => void purge(item)}>{t("trash.purge")}</Button>
                </div>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </LibraryShell>
  );
}
