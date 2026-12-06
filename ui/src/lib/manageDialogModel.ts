/**
 * Questions about the user's own things, asked in the app's dialog instead of the browser's: a session or a template to delete, the
 * graph a template copy would replace, and the name of a session or template. Plain data, like the other dialog models: the dialog
 * turns it into words in the language of the screen.
 */

export type ManageKind = "purgeTrash" | "emptyTrash" | "deleteSession" | "deleteTemplate" | "replaceGraph" | "renameSession" | "saveTemplate" | "renameTemplate" | "discardRetouch" | "discardPhotoEdit" | "dropImageInputs" | "deleteRunningNodes" | "permanentDelete" | "renameConversation" | "deleteConversation" | "confirmManyImages" | "confirmVideo" | "connectForVideo";

export interface ManageDialogModel {
  readonly variant: "manage";
  readonly kind: ManageKind;
  /** The session or template the question is about; empty where the question names none. */
  readonly subject: string;
  /** What the name field starts with, or null for a yes-or-no question. */
  readonly name: string | null;
  /** What the optional description field starts with; only present on the saveTemplate question. */
  readonly description?: string;
}

/** What a yes to a name question sends back. */
export interface NameOutcome {
  readonly name: string;
  /** The optional description that was typed; only present for the saveTemplate question. */
  readonly description?: string;
}

export const deleteSessionDialog = (title: string): ManageDialogModel => ({ variant: "manage", kind: "deleteSession", subject: title, name: null });
export const deleteTemplateDialog = (name: string): ManageDialogModel => ({ variant: "manage", kind: "deleteTemplate", subject: name, name: null });
export const replaceGraphDialog = (): ManageDialogModel => ({ variant: "manage", kind: "replaceGraph", subject: "", name: null });
export const renameSessionDialog = (title: string): ManageDialogModel => ({ variant: "manage", kind: "renameSession", subject: title, name: title });
export const saveTemplateDialog = (): ManageDialogModel => ({ variant: "manage", kind: "saveTemplate", subject: "", name: "", description: "" });
export const renameTemplateDialog = (name: string): ManageDialogModel => ({ variant: "manage", kind: "renameTemplate", subject: name, name });
export const discardRetouchDialog = (): ManageDialogModel => ({ variant: "manage", kind: "discardRetouch", subject: "", name: null });
/** Lowering a node's input count (or a model change that does) would disconnect the images in `slots`, e.g. `img3, img4`. */
export const dropImageInputsDialog = (slots: string): ManageDialogModel => ({ variant: "manage", kind: "dropImageInputs", subject: slots, name: null });
/** Deleting a node that is generating stops its request, which the provider may still bill. */
export const deleteRunningNodesDialog = (): ManageDialogModel => ({ variant: "manage", kind: "deleteRunningNodes", subject: "", name: null });
export const discardPhotoEditDialog = (): ManageDialogModel => ({ variant: "manage", kind: "discardPhotoEdit", subject: "", name: null });
/** Removing something from the trash cannot be undone. */
export const purgeTrashDialog = (name: string): ManageDialogModel => ({ variant: "manage", kind: "purgeTrash", subject: name, name: null });
/** Deleting a result for good skips the trash: the file is gone and nothing can bring it back. */
export const permanentDeleteDialog = (name: string): ManageDialogModel => ({ variant: "manage", kind: "permanentDelete", subject: name, name: null });
export const emptyTrashDialog = (): ManageDialogModel => ({ variant: "manage", kind: "emptyTrash", subject: "", name: null });
/** A "talk to create" conversation: its name, and removing it (its results stay in the library). */
export const renameConversationDialog = (title: string): ManageDialogModel => ({ variant: "manage", kind: "renameConversation", subject: title, name: title });
export const deleteConversationDialog = (title: string): ManageDialogModel => ({ variant: "manage", kind: "deleteConversation", subject: title, name: null });
/** "Talk to create", before a request that costs far more than one picture is sent: `count` pictures, or a video. */
export const confirmManyImagesDialog = (count: number): ManageDialogModel => ({ variant: "manage", kind: "confirmManyImages", subject: String(count), name: null });
export const confirmVideoDialog = (): ManageDialogModel => ({ variant: "manage", kind: "confirmVideo", subject: "", name: null });
/** A video was asked for and the Grok account that makes videos is not connected: a yes goes to the account settings. */
export const connectForVideoDialog = (): ManageDialogModel => ({ variant: "manage", kind: "connectForVideo", subject: "", name: null });
