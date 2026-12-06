import { compressionRequest, partialImageRequest } from "../lib/imageLaneControls";
import { clearClassicPartial, setClassicPartial } from "../lib/classicPartialPreview";
import { captureLaneRequest } from "../lib/laneCooldownUi";
import type {
  GenerateItem,
  GenerateResponse,
  MultimodeGenerateResponse,
} from "../types";
import { isMultiResponse } from "../types";
import {
  postGenerateStream,
  postMultimodeGenerateStream,
} from "../lib/api";
import { handleError } from "../lib/errorHandler";
import { notifyGenerated } from "./feedbackToasts";
import { t } from "../i18n";
import {
  normalizeCount,
} from "./storePersistence";
import {
  type PersistedInFlight,
  stripDataUrlPrefix,
  saveInFlight,
  mergeMultimodeImages,
  isCanceledGenerationError,
  type MultimodeSequenceState,
} from "./storeHelpers";
import { addHistory } from "./storeGraphSave";
import { segmentsSession } from "../lib/segments";
import type { AppState } from "./storeTypes";
import { naiPayloadFields } from "../lib/naiPayload";
import { clearFlightAbort, registerFlightAbort } from "./flightAbortRegistry";
import { prepareClassicPrompt } from "./prepareMpwGeneration";
import { coreImageRequestModel } from "../lib/coreSelection";
import { imageRequestOptions } from "../lib/imageOptionSupport";
import { classicAnewPayload, rememberClassicRequest } from "../lib/classicHold";
import { noteClassicFailureImpl, refreshClassicHoldsImpl } from "./storeClassicHold";
import { isCanceledInDoubt } from "../lib/canceledInDoubt";
import { pickedReasoningEffort } from "../lib/reasoning";

type StoreSet = (p: Partial<AppState> | ((s: AppState) => Partial<AppState>)) => void;
type StoreGet = () => AppState;

function selectedElementIds(state: AppState): string[] {
  const ids = (state as AppState & { selectedElementIds?: unknown }).selectedElementIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
}

/** The explicit "generate anew" of a classic request: the request as it was sent, and the attempts in doubt it names. */
export interface ClassicAnew {
  readonly payload: Record<string, unknown>;
  readonly supersedesAttemptIds: readonly string[];
}

/** What `prepareClassicPrompt` would have produced for a request that was already prepared and sent once. */
function preparedFromPayload(payload: Record<string, unknown>): NonNullable<Awaited<ReturnType<typeof prepareClassicPrompt>>> {
  return {
    prompt: String(payload.prompt ?? ""),
    composerPrompt: (payload.composerPrompt as string | null | undefined) ?? null,
    composerInsertedPrompts: (payload.composerInsertedPrompts as never) ?? [],
    mode: (payload.mode as never) ?? "auto",
  } as NonNullable<Awaited<ReturnType<typeof prepareClassicPrompt>>>;
}

export async function generateMultimodeImpl(
  sizeOverride: string | undefined,
  set: StoreSet,
  get: StoreGet,
  anew?: ClassicAnew,
): Promise<void> {
  const s = get(), laneRequest = captureLaneRequest(s.provider);
  if (s.uiMode !== "classic") return;
  const prepared = anew ? preparedFromPayload(anew.payload) : await prepareClassicPrompt(s, set, get);
  if (!prepared) return;
  const { prompt, composerPrompt, composerInsertedPrompts } = prepared;
  const size = sizeOverride ?? s.getResolvedSize();
  const flightId = `mm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const controller = new AbortController();
  registerFlightAbort(flightId, controller);
  const startedAt = Date.now();
  const autoSelectStartedAt = startedAt;
  const requested = normalizeCount(s.multimodeMaxImages);
  const newFlight: PersistedInFlight = {
    id: flightId,
    prompt,
    startedAt,
    kind: "multimode",
    composerPrompt,
    composerInsertedPrompts,
  };
  const initialSequence: MultimodeSequenceState = {
    sequenceId: flightId,
    requestId: flightId,
    requested,
    returned: 0,
    images: [],
    partials: [],
    status: "pending",
  };
  set((state) => {
    const inFlight = [...state.inFlight, newFlight];
    saveInFlight(inFlight);
    return {
      activeGenerations: state.activeGenerations + 1,
      inFlight,
      activeFlightIds: new Set([...state.activeFlightIds, flightId]),
      multimodeSequences: { ...state.multimodeSequences, [flightId]: initialSequence },
      multimodePreviewFlightId: flightId,
    };
  });
  get().startInFlightPolling();

  try {
    const built = {
      prompt,
      ...imageRequestOptions(s.provider, coreImageRequestModel(s), { quality: s.quality, size,
        format: s.format, moderation: s.moderation, imageToolModel: s.imageToolModel ?? undefined,
        reasoningEffort: pickedReasoningEffort(s), webSearchEnabled: s.webSearchEnabled }),
      maxImages: requested,
      requestId: flightId,
      mode: prepared.mode,
      composerPrompt,
      composerInsertedPrompts,
      // Always empty now, but the field stays on the wire: the server's intent key hashes the whole body (`classicIntentKey`), so
      // dropping it would stop a request left "outcome unknown" before the update from matching its retry (a second billed call).
      presetIds: [],
      elementIds: selectedElementIds(s),
      ...naiPayloadFields(s),
      ...(s.providerUrlReference
        ? { providerUrl: s.providerUrlReference }
        : s.referenceImages.length
          ? { references: s.referenceImages.map(stripDataUrlPrefix) }
          : {}),
    };
    const payload = (anew ? classicAnewPayload("multimode", anew, flightId) : built) as typeof built;
    // The request is kept (in memory) so that an explicit "generate anew" can send the same thing again.
    rememberClassicRequest(flightId, { kind: "multimode", payload });
    const res: MultimodeGenerateResponse = await postMultimodeGenerateStream(
      payload,
      {
        onPartial: (partial) => {
          set((state) => {
            const current = state.multimodeSequences[flightId];
            if (!current) return {};
            return {
              multimodeSequences: {
                ...state.multimodeSequences,
                [flightId]: {
                  ...current,
                  partials: [
                    ...current.partials,
                    { image: partial.image, index: partial.index ?? null },
                  ].slice(-requested),
                },
              },
            };
          });
        },
        onImage: (image) => {
          set((state) => {
            const current = state.multimodeSequences[flightId];
            if (!current) return {};
            const images = mergeMultimodeImages(current.images, [image]);
            if (images.length === current.images.length) return {};
            return {
              multimodeSequences: {
                ...state.multimodeSequences,
                [flightId]: {
                  ...current,
                  sequenceId: image.sequenceId ?? current.sequenceId,
                  returned: images.length,
                  images,
                  status: "partial",
                },
              },
            };
          });
        },
      },
      { signal: controller.signal },
    );

    const items = res.images.map((image) => ({
      ...image,
      prompt,
      elapsed: Number.parseFloat(res.elapsed),
      provider: res.provider,
      usage: res.usage,
      requestId: image.requestId ?? res.requestId ?? flightId,
      composerPrompt,
      composerInsertedPrompts,
      quality: res.quality,
      size: res.size,
      model: res.model ?? null,
      imageToolModel: res.imageToolModel ?? null,
    }));
    for (const item of items) {
      segmentsSession.recordGeneration(item);
      await addHistory(item, set, get, { autoSelectStartedAt });
    }
    set((state) => ({
      multimodeSequences: {
        ...state.multimodeSequences,
        [flightId]: (() => {
          const current = state.multimodeSequences[flightId];
          const images = mergeMultimodeImages(current?.images ?? [], items);
          return {
            sequenceId: res.sequenceId,
            requestId: flightId,
            requested: res.requested,
            returned: images.length,
            images,
            partials: [],
            status: res.status,
            elapsed: res.elapsed,
          };
        })(),
      },
    }));
    const toastKey = res.status === "complete" ? "multimode.complete" : "multimode.partial";
    get().showToast(t(toastKey, { returned: res.returned, requested: res.requested, elapsed: res.elapsed }));
    if (anew) void refreshClassicHoldsImpl(set, get);
  } catch (err) {
    if (!isCanceledInDoubt(err) && ((err as Error).name === "AbortError" || isCanceledGenerationError(err))) {
      set((state) => {
        const current = state.multimodeSequences[flightId];
        if (!current) return {};
        return {
          multimodeSequences: {
            ...state.multimodeSequences,
            [flightId]: {
              ...current,
              status: "canceled",
            },
          },
        };
      });
    } else {
      set((state) => {
        const current = state.multimodeSequences[flightId];
        if (!current) return {};
        return {
          multimodeSequences: {
            ...state.multimodeSequences,
            [flightId]: { ...current, status: "error", error: (err as Error).message },
          },
        };
      });
      // An outcome in doubt is a notice with "check again", not an error with a way to resend.
      if (!noteClassicFailureImpl(err, flightId, set, get)) handleError(err, get(), laneRequest);
    }
  } finally {
    const remaining = get().inFlight.filter((f) => f.id !== flightId);
    saveInFlight(remaining);
    clearFlightAbort(flightId);
    set((state) => {
      const nextFlights = new Set(state.activeFlightIds);
      nextFlights.delete(flightId);
      let nextPreview = state.multimodePreviewFlightId;
      const finalStatus = state.multimodeSequences[flightId]?.status;
      const isCleanFinish = finalStatus === "complete" || finalStatus === "partial";
      if (nextPreview === flightId && !isCleanFinish) {
        const fallbackIds = [...nextFlights];
        nextPreview = fallbackIds.length > 0
          ? fallbackIds[fallbackIds.length - 1]
          : null;
      }
      const nextSequences = { ...state.multimodeSequences };
      if (isCleanFinish && nextPreview !== flightId) {
        delete nextSequences[flightId];
      }
      return {
        activeGenerations: Math.max(0, state.activeGenerations - 1),
        inFlight: remaining,
        activeFlightIds: nextFlights,
        multimodePreviewFlightId: nextPreview,
        multimodeSequences: nextSequences,
      };
    });
  }
}

export async function runGenerateImpl(
  sizeOverride: string | undefined,
  set: StoreSet,
  get: StoreGet,
  anew?: ClassicAnew,
): Promise<void> {
  const s = get(), laneRequest = captureLaneRequest(s.provider);
  const prepared = anew ? preparedFromPayload(anew.payload) : await prepareClassicPrompt(s, set, get);
  if (!prepared) return;
  const { prompt, composerPrompt, composerInsertedPrompts } = prepared;

  const size = sizeOverride ?? s.getResolvedSize();

  const flightId = `f_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const controller = new AbortController();
  registerFlightAbort(flightId, controller);
  const startedAt = Date.now();
  const autoSelectStartedAt = startedAt;
  set((state) => {
    const inFlight: PersistedInFlight[] = [...state.inFlight,
      { id: flightId, prompt, startedAt, composerPrompt, composerInsertedPrompts }];
    saveInFlight(inFlight);
    return { activeGenerations: state.activeGenerations + 1, inFlight };
  });
  get().startInFlightPolling();

  try {
    const built = {
      prompt,
      ...imageRequestOptions(s.provider, coreImageRequestModel(s), { quality: s.quality, size,
        format: s.format, moderation: s.moderation, imageToolModel: s.imageToolModel ?? undefined,
        reasoningEffort: pickedReasoningEffort(s), webSearchEnabled: s.webSearchEnabled }),
      // NovelAI's Opus free tier covers one image per request, and the server
      // fans this out into n separate upstream calls. Forcing 1 is the behavior
      // that makes hiding CountPicker honest instead of cosmetic.
      n: s.provider === "nai" || s.provider === "kie" ? 1 : s.count, ...compressionRequest(s), ...partialImageRequest(s),
      storyboard: s.storyboardActive || undefined,
      requestId: flightId,
      mode: prepared.mode,
      composerPrompt,
      composerInsertedPrompts,
      // Kept as an empty list for the same reason as the multimode payload above: the intent key hashes the body as sent.
      presetIds: [],
      elementIds: selectedElementIds(s),
      ...naiPayloadFields(s),
      ...(s.providerUrlReference
        ? { providerUrl: s.providerUrlReference }
        : s.referenceImages.length
          ? { references: s.referenceImages.map(stripDataUrlPrefix) }
          : {}),
    };
    // Generating anew asks for exactly as many images as there are attempts in doubt: each new image replaces one of them.
    const payload = (anew ? classicAnewPayload("generate", anew, flightId) : built) as typeof built;
    rememberClassicRequest(flightId, { kind: "generate", payload });

    const res: GenerateResponse = await postGenerateStream(payload, { signal: controller.signal, onPartial: (image) => setClassicPartial(flightId, image) });

    if (isMultiResponse(res) && res.images.length > 1) {
      for (const img of res.images) {
        const item: GenerateItem = {
          image: img.image,
          filename: img.filename,
          reasoningEffort: res.reasoningEffort,
          prompt,
          composerPrompt,
          composerInsertedPrompts,
          elapsed: res.elapsed,
          provider: res.provider,
          providerUrl: img.providerUrl ?? null,
          usage: res.usage,
          requestId: res.requestId ?? flightId,
          quality: res.quality,
          size: res.size,
          actualPrompt: res.actualPrompt,
          model: res.model ?? null,
          imageToolModel: res.imageToolModel ?? null,
          createdAt: img.createdAt ?? Date.now(),
        };
        segmentsSession.recordGeneration(item);
        await addHistory(item, set, get, { autoSelectStartedAt });
      }
      notifyGenerated(get(), t("toast.generatedBatch", { count: res.images.length, elapsed: res.elapsed }), res.images[0]?.filename ?? null, res.images.length);
    } else {
      let item: GenerateItem;
      if (isMultiResponse(res)) {
        const first = res.images[0];
        item = {
          image: first.image,
          filename: first.filename,
          reasoningEffort: res.reasoningEffort,
          prompt,
          composerPrompt,
          composerInsertedPrompts,
          elapsed: res.elapsed,
          provider: res.provider,
          providerUrl: first.providerUrl ?? null,
          usage: res.usage,
          requestId: res.requestId ?? flightId,
          quality: res.quality,
          size: res.size,
          actualPrompt: res.actualPrompt,
          model: res.model ?? null,
          imageToolModel: res.imageToolModel ?? null,
          createdAt: first.createdAt ?? Date.now(),
        };
      } else {
        item = {
          image: res.image,
          filename: res.filename,
          reasoningEffort: res.reasoningEffort,
          prompt,
          composerPrompt,
          composerInsertedPrompts,
          elapsed: res.elapsed,
          provider: res.provider,
          providerUrl: res.providerUrl ?? null,
          usage: res.usage,
          requestId: res.requestId ?? flightId,
          quality: res.quality,
          size: res.size,
          actualPrompt: res.actualPrompt,
          model: res.model ?? null,
          imageToolModel: res.imageToolModel ?? null,
          createdAt: res.createdAt ?? Date.now(),
        };
      }
      segmentsSession.recordGeneration(item);
      await addHistory(item, set, get, { autoSelectStartedAt });
      notifyGenerated(get(), t("toast.generatedSingle", { elapsed: res.elapsed }), item.filename ?? null);
    }
    // Some of the images asked for did not come and may have been billed: say so, and show them in the notice.
    const unresolved = (res as { unresolved?: unknown[] }).unresolved;
    if (Array.isArray(unresolved) && unresolved.length > 0) {
      const received = isMultiResponse(res) ? res.images.length : 1;
      get().showToast(t("hold.partial", { received, missing: unresolved.length }), true);
    }
    if (anew || (Array.isArray(unresolved) && unresolved.length > 0)) void refreshClassicHoldsImpl(set, get);
  } catch (err) {
    if (noteClassicFailureImpl(err, flightId, set, get)) {
      // In doubt: the notice has it.
    } else if (!(err instanceof Error && err.name === "AbortError") && !isCanceledGenerationError(err)) handleError(err, get(), laneRequest);
  } finally {
    clearClassicPartial(flightId); const remaining = get().inFlight.filter((f) => f.id !== flightId);
    saveInFlight(remaining);
    clearFlightAbort(flightId);
    set({
      activeGenerations: Math.max(0, get().activeGenerations - 1),
      inFlight: remaining,
    });
  }
}
