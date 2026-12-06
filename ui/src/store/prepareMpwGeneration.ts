import { jsonFetch } from "../lib/api-core";
import { isMpwFinal, rememberMpwFinal, mpwFinalContext } from "../lib/mpwPreferences";
import { mpwErrorMessage } from "../lib/mpwErrorMessage";
import { composePrompt, cloneInsertedPrompts, saveGenerationDefaultsPatch } from "./storePersistence";
import { useMpwStore } from "./mpwStore";
import type { AppState, StoreSet, StoreGet } from "./storeTypes";
import { classicMpwReferences, classicReferenceSignature, mpwReferenceDigest } from '../lib/mpwReferences';
import { MpwError } from '../../../lib/mpw/service';

export async function prepareClassicPrompt(s: AppState, set: StoreSet, get: StoreGet) {
  const input = composePrompt(s.prompt, s.insertedPrompts);
  const mpw = useMpwStore.getState();
  if (mpw.phase === "preparing") return null;
  if (!input.trim() && (!mpw.enabled || !s.referenceImages.length && !s.selectedElementIds?.length)) return null;
  const provider: "gpt" | "grok" | "gemini" = s.provider === "grok" || s.provider === "grok-api" ? "grok" : s.provider === "gemini-api" ? "gemini" : "gpt";
  const snapshot = classicReferenceSignature(s);
  const unchanged = () => get().activeSessionId === s.activeSessionId && composePrompt(get().prompt, get().insertedPrompts) === input && get().provider === s.provider
    && classicReferenceSignature(get()) === snapshot;
  if (!mpw.enabled) return { prompt: input, composerPrompt: s.prompt, composerInsertedPrompts: cloneInsertedPrompts(s.insertedPrompts), mode: s.promptMode };
  const controller = new AbortController();
  useMpwStore.setState({ phase: "preparing", error: null, cancel: () => controller.abort() });
  try {
    await mpw.refresh();
    const refreshed = useMpwStore.getState(), model = refreshed.models[mpw.engine];
    if (!refreshed.enabled || refreshed.engine !== mpw.engine || !refreshed.connected[mpw.engine] || !refreshed.modelOptions[mpw.engine].includes(model)) throw new MpwError("MPW_UNUSABLE", "The MPW connection or reasoning model is not usable.");
    const selectionUnchanged = () => { const current = useMpwStore.getState(); return current.enabled && current.engine === mpw.engine && current.models[mpw.engine] === model && current.connected[mpw.engine]; };
    const references = await classicMpwReferences(s, controller.signal);
    // The second and third places held the applied built-in presets and their fragment. They stay, empty, so the signature of a
    // final remembered (localStorage) before the presets were removed is still the one computed here and that final is reused.
    const signature = JSON.stringify([provider, [], "", mpw.engine, model, s.provider, s.imageModel, await mpwReferenceDigest(references)]);
    if (controller.signal.aborted || !unchanged() || !selectionUnchanged()) throw new DOMException('Canceled', 'AbortError');
    const context = isMpwFinal(input) ? mpwFinalContext(input) : undefined;
    const reuse = context?.signature === signature;
    if (context && !reuse && context.input === undefined) throw new MpwError('MPW_SOURCE_REQUIRED', 'References or the reasoning model changed; the original request is needed.');
    // Even a cached final crosses the current auth/model gate above.
    if (reuse) { useMpwStore.setState({ phase: 'idle', error: null }); return { prompt: input, composerPrompt: input, composerInsertedPrompts: [], mode: 'direct' as const }; }
    const sourceInput = context?.input ?? input;
    const response = await jsonFetch<{ finalPrompt: string }>("/api/mpw/prepare", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input: sourceInput, engine: mpw.engine, model, references, ...(s.provider && s.imageModel ? { target: { provider: s.provider, model: s.imageModel } } : {}) }), signal: controller.signal,
    });
    if (controller.signal.aborted || !unchanged() || !selectionUnchanged()) throw new DOMException("Canceled", "AbortError");
    if (typeof response.finalPrompt !== "string" || !response.finalPrompt.trim() || response.finalPrompt.length > 4000 || response.finalPrompt.includes("\0")) throw new Error("Invalid final");
    const finalPrompt = response.finalPrompt;
    rememberMpwFinal(finalPrompt, { signature, input: sourceInput });
    saveGenerationDefaultsPatch({ prompt: finalPrompt, insertedPrompts: [] });
    set({ prompt: finalPrompt, insertedPrompts: [] });
    useMpwStore.setState({ phase: "idle", error: null });
    return { prompt: finalPrompt, composerPrompt: finalPrompt, composerInsertedPrompts: [], mode: "direct" as const };
  } catch (error) {
    const canceled = controller.signal.aborted || (error instanceof Error && error.name === "AbortError");
    useMpwStore.setState({ phase: canceled ? "canceled" : "failed", error: canceled ? null : mpwErrorMessage(error) });
    return null;
  } finally { useMpwStore.setState({ cancel: null }); }
}
