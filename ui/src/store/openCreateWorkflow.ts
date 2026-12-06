import { useAppStore } from "./useAppStore";
import { useMpwStore } from "./mpwStore";
import { formRunHoldsWish } from "./openGuards";
import { createRouteOf, formSourceOf } from "./storeFormRun";
import { formBindingsOf, laneTakesTemplate, type FormBindings } from "../lib/basicImageForm";
import { formWorkflowSessionFor, rememberFormWorkflowSession, toCanvasGraph, workflowOpenPrompt } from "../lib/basicImageCanvas";
import { commitGraphSnapshot } from "../lib/nodeStudioGraph";
import { clearNodeRefs, loadNodeRefs, saveNodeRefs } from "../lib/nodeRefStorage";
import { navigateTo } from "../lib/navigate";
import { t } from "../i18n";
import { falNodeLabel } from "../lib/falModelNodes";
import { mpwHeldOffModel } from "./mpwEntryGuard";

/**
 * "Open in workflow": the form's values become the three nodes of `basic-image` in a session of their own, and the app goes to the
 * node screen. Opening is a local act: it submits nothing, prepares no MPW and reserves no credit, so the user presses the
 * run button of the node screen to run it, with the same plan check any graph run has.
 */

const IMAGE_NODE = "image";

type Canvas = ReturnType<typeof toCanvasGraph>;

/** The references are held by the browser, not by the saved graph; a copy that did not stick would open a graph without them. */
function keepReferences(sessionId: string, canvas: Canvas): void {
  const refs = canvas.nodes.find((node) => node.id === IMAGE_NODE)?.data.referenceImages ?? [];
  if (!refs.length) return;
  saveNodeRefs(sessionId, IMAGE_NODE, refs);
  if (JSON.stringify(loadNodeRefs(sessionId, IMAGE_NODE)) !== JSON.stringify(refs)) throw new Error("REFERENCES_NOT_KEPT");
}

async function drawInto(sessionId: string, canvas: Canvas): Promise<void> {
  const startVersion = useAppStore.getState().activeSessionGraphVersion ?? 0;
  keepReferences(sessionId, canvas);
  if (!commitGraphSnapshot({ nodes: [...canvas.nodes], edges: [...canvas.edges], reason: "template" })) throw new Error("GRAPH_REFUSED");
  await useAppStore.getState().flushGraphSave("manual");
  const after = useAppStore.getState();
  // A conflict reloads the session without throwing, so "saved" is what the store says now: this session, the nodes, a newer version.
  if (after.activeSessionId !== sessionId || after.graphNodes.length !== canvas.nodes.length || (after.activeSessionGraphVersion ?? 0) <= startVersion) {
    throw new Error("GRAPH_NOT_SAVED");
  }
}

/** The new session is removed and the one the user was in is shown again. */
async function rollBack(created: string, previous: string | null): Promise<void> {
  clearNodeRefs(created, IMAGE_NODE);
  await useAppStore.getState().deleteSessionById(created);
  if (previous && useAppStore.getState().activeSessionId !== previous) await useAppStore.getState().switchSession(previous);
}

/** Always a new session: the fixed node ids allow one instance of the workflow per session. Returns whether the node screen was opened. */
export async function openBasicImageInNewSession(bindings: FormBindings): Promise<boolean> {
  const state = useAppStore.getState();
  let canvas: Canvas;
  try { canvas = toCanvasGraph(bindings); } catch { state.showToast(t("workflowOpen.referenceNotEmbeddable"), true); return false; }
  const previous = state.activeSessionId;
  try { await state.flushGraphSave("switch-session"); } catch { state.showToast(t("modal.sessionSwitchSaveFailed"), true); return false; }
  await state.createAndSwitchSession(t("workflowOpen.sessionTitle"));
  const created = useAppStore.getState().activeSessionId;
  if (!created || created === previous) return false;
  try {
    await drawInto(created, canvas);
  } catch {
    await rollBack(created, previous);
    useAppStore.getState().showToast(t("workflowOpen.saveFailed"), true);
    return false;
  }
  rememberFormWorkflowSession(bindings, created);
  navigateTo("node");
  return true;
}

export async function openCreateWorkflow(): Promise<void> {
  const state = useAppStore.getState();
  if (state.sessionLoading) { state.showToast(t("workflowOpen.busy"), true); return; }
  const route = createRouteOf(state);
  if (route.kind !== "template") { state.showToast(t("workflowOpen.classic"), true); return; }
  // The ledger holds a wish per scope and the new session is another scope from the form's: a request of the form that is running or
  // in doubt would not be seen from the workflow, so it is settled first.
  if (formRunHoldsWish(route.bindings)) { state.showToast(t("workflowOpen.formHeld"), true); return; }
  let bindings: FormBindings;
  const mpwOn = useMpwStore.getState().enabled;
  const heldOffModel = mpwHeldOffModel(route.bindings.model);
  try {
    bindings = { ...route.bindings, prompt: workflowOpenPrompt(String(route.bindings.prompt ?? ""), mpwOn) };
  } catch { state.showToast(t("workflowOpen.originalMissing"), true); return; }
  const known = formWorkflowSessionFor(bindings);
  if (known && state.sessions.some((session) => session.id === known)) {
    await state.switchSession(known);
    if (useAppStore.getState().activeSessionId === known) navigateTo("node");
    return;
  }
  const opened = await openBasicImageInNewSession(bindings);
  if (opened && heldOffModel) useAppStore.getState().showToast(t("workflowOpen.mpwHeldOff", { model: falNodeLabel(t, heldOffModel) }));
}

/** The built-in "basic image" card of the template picker: the workflow with the form's model and size, and no prompt or references. */
export async function openBlankBasicImage(): Promise<boolean> {
  const state = useAppStore.getState();
  // A lane the template does not take stays on the classic path; the card does not carry it into a session by another name.
  if (!laneTakesTemplate(state.provider)) { state.showToast(t("workflowOpen.laneNotTaken"), true); return false; }
  const { references: _references, ...own } = formBindingsOf(formSourceOf(useAppStore.getState()));
  const heldOffModel = mpwHeldOffModel(own.model);
  const opened = await openBasicImageInNewSession({ ...own, prompt: "" });
  if (opened && heldOffModel) useAppStore.getState().showToast(t("workflowOpen.mpwHeldOff", { model: falNodeLabel(t, heldOffModel) }));
  return opened;
}
