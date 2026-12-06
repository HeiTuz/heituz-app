import { useCallback, useEffect, useRef, useState } from "react";
import { File } from "expo-file-system";
import { faceReducer, initialState, type BodyId, type FaceAction, type FaceState } from "./faceModel";
import { pickTrialSheet, sameRetouch, type SheetRequest } from "./faceSheet";
import { loadFaceEnrollment, saveFaceEnrollment } from "./faceStorage";
import { toImageUri } from "./firstFlow";
import { useLocale } from "./i18n";
import { listFaceSheets, listSamples } from "./previewFiles";
import { faceSlot, untaggedFraming, type FrameSource, type StyleFraming } from "./styleFraming";
import { generationDelayMs } from "./trialGeneration";
import { createEnrollmentJobs, type EnrollmentJob } from "./enrollmentJob";
import type { TrialWallet } from "./trialWallet";

type Enrollment = { state: FaceState; bodySheet: string | null };

function readEnrollment() {
  try {
    return { enrollment: loadFaceEnrollment(), loadFailed: false };
  } catch {
    return { enrollment: { state: initialState, bodySheet: null }, loadFailed: true };
  }
}

// 촬영 사본과 시험 표본의 경로가 달라도 내용이 같은 경우에만 기록 시트를 보여 준다.
function trialImage(request: SheetRequest) {
  const records = listFaceSheets().filter((sheet) => sameRetouch(sheet, request));
  for (const record of records) {
    const subject = new File(toImageUri(record.subject));
    if (!subject.exists) continue;
    const hash = subject.md5;
    if (hash && request.shots.every((shot) => {
      if (!shot) return true;
      const file = new File(toImageUri(shot));
      return file.exists && file.size === subject.size && file.md5 === hash;
    })) return { path: record.path, origin: "recorded" as const };
  }
  return pickTrialSheet(request, []);
}

function useEnrollmentState() {
  const { t } = useLocale();
  const [loaded] = useState(readEnrollment);
  const [enrollment, setEnrollment] = useState<Enrollment>(loaded.enrollment);
  const current = useRef(enrollment);
  const unreadable = useRef(loaded.loadFailed);
  const [storageError, setStorageError] = useState<string | null>(loaded.loadFailed ? t("face.storageLoadFailed") : null);
  const update = useCallback((next: Enrollment) => {
    current.current = next;
    setEnrollment(next);
  }, []);
  const commit = useCallback((state: FaceState, bodySheet: string | null) => {
    try {
      update(saveFaceEnrollment(state, bodySheet));
      unreadable.current = false;
      setStorageError(null);
      return true;
    } catch {
      setStorageError(t("face.storageSaveFailed"));
      return false;
    }
  }, [update, t]);
  function retryRead() {
    const retry = readEnrollment();
    if (!retry.loadFailed) {
      unreadable.current = false;
      update(retry.enrollment);
      setStorageError(null);
    }
  }
  return { enrollment, current, unreadable, storageError, update, commit, retryRead };
}

function resolveTrialOutput<Output>(failNext: boolean, resolve: () => Output) {
  try {
    return failNext ? null : resolve();
  } catch {
    return null;
  }
}

function useEnrollmentJobs(wallet: TrialWallet, { current, unreadable, update, commit, retryRead }: ReturnType<typeof useEnrollmentState>) {
  const [job, setJob] = useState<EnrollmentJob | null>(null);
  const [jobs] = useState(() => createEnrollmentJobs(setJob));
  const delayMs = generationDelayMs(process.env.EXPO_PUBLIC_HEITUZ_SLOW_TRIAL);
  useEffect(() => () => jobs.clear(false), [jobs]);

  function completeFace(request: SheetRequest) {
    const { state, bodySheet } = current.current;
    if (state.pending?.id !== request.id) return false;
    const image = resolveTrialOutput(state.failNext, () => trialImage(request));
    const action: FaceAction = image
      ? { type: "sheetReady", id: request.id, image }
      : { type: "sheetFailed", id: request.id };
    update({ state: faceReducer(state, action), bodySheet });
    return image !== null;
  }

  function prepareBody(body: BodyId): boolean {
    if (unreadable.current) {
      retryRead();
      return false;
    }
    if (!current.current.state.confirmed) return false;
    return jobs.start("body", wallet, delayMs, () => {
      const previous = current.current;
      const path = resolveTrialOutput(previous.state.failNext, () =>
        listSamples().find((entry) => entry.id === "juri-fullbody-standing.png")?.path
        ?? previous.state.shots[0]
        ?? previous.state.confirmed?.path);
      const state = previous.state.failNext
        ? faceReducer(previous.state, { type: "setFailNext", value: false })
        : previous.state;
      if (path) return commit(faceReducer(state, { type: "setBody", value: body }), path);
      if (state !== previous.state) update({ ...previous, state });
      return false;
    });
  }

  function startFace(request: SheetRequest) {
    return jobs.start("face", wallet, delayMs, () => completeFace(request));
  }

  return { job, startFace, prepareBody, clearJob: jobs.clear };
}

export function useFaceReference(wallet: TrialWallet) {
  const storage = useEnrollmentState();
  const { enrollment, current, unreadable, storageError, update, commit, retryRead } = storage;
  const { job, startFace, prepareBody, clearJob } = useEnrollmentJobs(wallet, storage);
  const [framing, setFraming] = useState<StyleFraming>(untaggedFraming);
  const [source, setSource] = useState<FrameSource>("photo");

  function dispatch(action: FaceAction): boolean {
    if (action.type === "setBody" && action.value) return prepareBody(action.value);
    if (action.type === "sheetReady" || action.type === "sheetFailed") return false;
    if (unreadable.current && action.type !== "deleteAll") {
      retryRead();
      return false;
    }
    const previous = current.current;
    const state = faceReducer(previous.state, action);
    if (state === previous.state) return false;
    const resetBody = action.type === "deleteAll" || action.type === "confirmSheet";
    const bodySheet = resetBody ? null : previous.bodySheet;
    if (action.type === "requestSheet") {
      const request = state.pending;
      if (!request || !startFace(request)) return false;
      update({ state, bodySheet });
    } else if (action.type === "setFailNext") {
      update({ state, bodySheet });
    } else if (!commit(state, bodySheet)) return false;
    if (resetBody || (action.type === "clearShots" && previous.state.pending)) clearJob();
    if (action.type === "deleteAll") setSource("photo");
    return true;
  }

  function changeFraming(next: StyleFraming) {
    setFraming(next);
    if (!faceSlot(next).enabled) setSource("photo");
  }
  function dismissBodyJob() {
    if (job?.kind === "body" && job.status !== "pending") clearJob();
  }
  const bodyPending = job?.kind === "body" && job.status === "pending";
  return { ...enrollment, dispatch, storageError, framing, changeFraming, source, setSource, job, bodyPending, prepareBody, dismissBodyJob };
}
