import { useState, type FormEvent } from "react";
import { useI18n } from "../../i18n";
import type { ManageDialogModel, ManageKind } from "../../lib/manageDialogModel";
import type { DialogOutcome } from "../../lib/runPlanDialogModel";
import { DialogActions } from "./DialogActions";

/**
 * The app's dialog for a question about the user's own session or template (delete, replace, name). A delete or replace question
 * starts on "cancel", like the other confirmations; a name question starts on its field and Enter sends the name.
 */

type Translate = (key: string, vars?: Record<string, string | number>) => string;

export function manageTitle(t: Translate, kind: ManageKind): string {
  switch (kind) {
    case "deleteSession": return t("session.deleteTitle");
    case "deleteTemplate": return t("nodeStudio.templates.delete");
    case "replaceGraph": return t("manage.replaceTitle");
    case "renameSession": return t("session.renameTitle");
    case "saveTemplate": return t("manage.saveTemplateTitle");
    case "renameTemplate": return t("nodeStudio.templates.rename");
    case "discardRetouch": return t("manage.discardRetouchTitle");
    case "discardPhotoEdit": return t("manage.discardPhotoEditTitle");
    case "dropImageInputs": return t("manage.dropImageInputsTitle");
    case "deleteRunningNodes": return t("manage.deleteRunningTitle");
    case "purgeTrash": return t("manage.purgeTrashTitle");
    case "permanentDelete": return t("manage.permanentDeleteTitle");
    case "emptyTrash": return t("manage.emptyTrashTitle");
    case "renameConversation": return t("agent.renameSession");
    case "deleteConversation": return t("agent.deleteSession");
    case "confirmManyImages": return t("agent.confirm.manyTitle");
    case "confirmVideo": return t("agent.confirm.videoTitle");
    case "connectForVideo": return t("agent.videoUsesGrok");
  }
}

/** The sentence of a yes-or-no question, or the label of a name field. */
function manageText(t: Translate, model: ManageDialogModel): string {
  switch (model.kind) {
    case "deleteSession": return t("session.deleteConfirm", { title: model.subject });
    case "deleteTemplate": return t("nodeStudio.templates.deleteConfirm", { name: model.subject });
    case "replaceGraph": return t("nodeStudio.templates.replaceConfirm");
    case "renameSession": return t("session.renamePrompt");
    case "saveTemplate": return t("nodeStudio.templates.namePrompt");
    case "renameTemplate": return t("nodeStudio.templates.renamePrompt");
    case "discardRetouch": return t("manage.discardRetouchConfirm");
    case "discardPhotoEdit": return t("manage.discardPhotoEditConfirm");
    case "dropImageInputs": return t("manage.dropImageInputsConfirm", { slots: model.subject });
    case "deleteRunningNodes": return t("manage.deleteRunningConfirm");
    case "purgeTrash": return t("manage.purgeTrashConfirm", { name: model.subject });
    case "permanentDelete": return t("manage.permanentDeleteConfirm", { name: model.subject });
    case "emptyTrash": return t("manage.emptyTrashConfirm");
    case "renameConversation": return t("agent.renamePrompt");
    case "deleteConversation": return t("agent.deleteConfirm", { title: model.subject });
    case "confirmManyImages": return t("agent.confirm.manyBody", { count: model.subject });
    case "confirmVideo": return t("agent.confirm.videoBody");
    case "connectForVideo": return t("agent.confirm.videoAccountBody");
  }
}

function manageAction(t: Translate, kind: ManageKind): string {
  switch (kind) {
    case "deleteSession": return t("common.delete");
    case "deleteTemplate": return t("nodeStudio.templates.delete");
    case "replaceGraph": return t("manage.replace");
    case "saveTemplate": return t("manage.save");
    case "discardRetouch": return t("manage.discardRetouch");
    case "discardPhotoEdit": return t("manage.discardPhotoEdit");
    case "dropImageInputs": return t("manage.dropImageInputs");
    case "deleteRunningNodes":
    case "purgeTrash":
    case "deleteConversation":
    case "emptyTrash": return t("common.delete");
    case "permanentDelete": return t("manage.permanentDeleteAction");
    case "renameSession":
    case "renameConversation":
    case "renameTemplate": return t("common.ok");
    case "confirmManyImages":
    case "confirmVideo": return t("agent.confirm.go");
    case "connectForVideo": return t("agent.confirm.connectGrok");
  }
}

export function ManageContent({ model, onSettle }: { model: ManageDialogModel; onSettle: (ok: boolean, outcome?: DialogOutcome) => void }) {
  const { t } = useI18n();
  const [name, setName] = useState(model.name ?? "");
  const [description, setDescription] = useState(model.description ?? "");
  const asksName = model.name !== null;
  const asksDescription = model.description !== undefined;
  const valid = !asksName || name.trim().length > 0;
  const send = (event?: FormEvent) => {
    event?.preventDefault();
    if (!valid) return;
    if (asksName) onSettle(true, asksDescription ? { name: name.trim(), description: description.trim() } : { name: name.trim() });
    else onSettle(true);
  };
  return (
    <form onSubmit={send}>
      <div id="run-plan-body" className="run-plan__body">
        {asksName ? (
          <>
            <label className="run-plan__name-field">
              <span>{manageText(t, model)}</span>
              <input data-modal-initial-focus type="text" autoComplete="off" value={name} onChange={(event) => setName(event.target.value)} />
            </label>
            {asksDescription ? (
              <label className="run-plan__name-field">
                <span>{t("nodeStudio.templates.descriptionPrompt")}</span>
                <input type="text" autoComplete="off" maxLength={2000} value={description} onChange={(event) => setDescription(event.target.value)} />
              </label>
            ) : null}
          </>
        ) : <p>{manageText(t, model)}</p>}
      </div>
      <DialogActions
        onCancel={() => onSettle(false)} cancelTakesFocus={!asksName}
        confirm={{ label: manageAction(t, model.kind), submit: true, disabled: !valid, variant: model.kind === "permanentDelete" ? "destructive" : "primary" }}
      />
    </form>
  );
}
