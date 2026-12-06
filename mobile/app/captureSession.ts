import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { File } from "expo-file-system";
import { androidCamera, cameraAccessFromNative, hasNativeCamera, parseCameraFrame } from "./androidCamera";
import { toImageUri } from "./firstFlow";
import { listSamples } from "./previewFiles";
import { nextCutIndex, type FaceAction, type FaceState, type Notice } from "./faceModel";
import { frameCanPass, initialCaptureClock, primaryReason, singlePhotoGuide, stepCapture,
  type CameraAccess, type CaptureReason } from "./captureGuide";
import { useLocale, type AppLocale, type TranslationKey } from "./i18n";
import { measureFrontPhoto } from "./frontPhotoMeasure";
import { discardPhotoInput, whileReadingPhoto } from "./photoInputLifetime";

type Session = {
  active: boolean; page: number; state: FaceState; dispatch: (action: FaceAction) => void;
  pickPhoto: () => Promise<string>; setNotice: (notice: Notice | null) => void;
};
type Frame = { cut: number; path: string; reasons: readonly CaptureReason[]; ready: boolean };

function useShutter(active: boolean, cut: number, passing: boolean, shoot: () => void) {
  const [manualHint, setManualHint] = useState(false);
  const capture = useRef(shoot);
  capture.current = shoot;
  const clock = useRef(initialCaptureClock());
  useEffect(() => {
    clock.current = initialCaptureClock();
    setManualHint(false);
  }, [cut, active]);
  useEffect(() => {
    if (!active || cut < 0) return;
    let foreground = AppState.currentState !== "background" && AppState.currentState !== "inactive";
    const reset = () => { clock.current = { ...clock.current, heldMs: 0, lastNow: null }; };
    reset();
    const tick = () => {
      if (!foreground) return;
      const step = stepCapture(clock.current, Date.now(), passing, true, cut);
      clock.current = step.clock;
      setManualHint(step.manualHint);
      if (step.auto) capture.current();
    };
    tick();
    const timer = setInterval(tick, 100);
    const app = AppState.addEventListener("change", (state) => { foreground = state === "active"; reset(); });
    return () => { clearInterval(timer); app.remove(); };
  }, [cut, active, passing]);
  return manualHint;
}

function useNativeCameraAccess(nativeCamera: boolean, active: boolean, page: number) {
  const [access, setAccess] = useState<CameraAccess>("unknown");
  const requestPromiseRef = useRef<Promise<CameraAccess> | null>(null);
  useEffect(() => {
    if (!nativeCamera || !active || (page !== 14 && page !== 15)) return;
    let alive = true;
    const sync = () => {
      void androidCamera().getAccess()
        .then((value) => { if (alive) setAccess(cameraAccessFromNative(value)); })
        .catch(() => undefined);
    };
    sync();
    const app = AppState.addEventListener("change", (state) => { if (state === "active") sync(); });
    return () => { alive = false; app.remove(); };
  }, [nativeCamera, active, page]);
  const requestAccess = (): Promise<CameraAccess> => {
    if (!nativeCamera) return Promise.resolve(access);
    if (requestPromiseRef.current) return requestPromiseRef.current;
    const pending = androidCamera().requestAccess()
      .then((value) => {
        const next = cameraAccessFromNative(value);
        setAccess(next);
        return next;
      })
      .catch(() => {
        setAccess("denied");
        return "denied" as const;
      })
      .finally(() => {
        if (requestPromiseRef.current === pending) requestPromiseRef.current = null;
      });
    requestPromiseRef.current = pending;
    return pending;
  };
  return { access, setAccess, requestAccess };
}

function useNativeFramePolling(enabled: boolean, cut: number, setFrame: (frame: Frame | null) => void) {
  useEffect(() => {
    if (!enabled || cut < 0) return;
    const poll = () => {
      try {
        const parsed = parseCameraFrame(androidCamera().pollFrame(cut));
        const reasons = parsed.ready ? parsed.reasons : (parsed.reasons.length > 0 ? parsed.reasons : ["missing" as const]);
        setFrame({ cut, path: "", reasons, ready: parsed.ready });
      } catch {
        setFrame({ cut, path: "", reasons: ["invalid-frame"], ready: false });
      }
    };
    poll();
    const timer = setInterval(poll, 120);
    return () => clearInterval(timer);
  }, [enabled, cut, setFrame]);
}

const CUT_DONE_KEYS: readonly TranslationKey[] = ["cut.frontDone", "cut.leftDone", "cut.rightDone"];

function useNativeCapture(props: Session, cut: number, reasons: readonly CaptureReason[], setFrame: (frame: Frame | null) => void) {
  const { t } = useLocale();
  const [capturing, setCapturing] = useState(false);
  const capturingRef = useRef(false);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);
  const captureStill = async () => {
    if (capturingRef.current || cut < 0) return;
    capturingRef.current = true;
    setCapturing(true);
    const targetCut = cut;
    const warning = primaryReason(reasons);
    try {
      const path = await androidCamera().captureStill();
      if (!mounted.current) return;
      if (!path) { props.setNotice({ tone: "error", message: t("choice.cameraFailed") }); return; }
      props.dispatch({ type: "setShot", index: targetCut, path, warning });
      setFrame(null);
      props.setNotice({ tone: "info", message: t(CUT_DONE_KEYS[targetCut] ?? "cut.frontDone") });
    } catch {
      if (mounted.current) props.setNotice({ tone: "error", message: t("choice.cameraFailed") });
    } finally {
      capturingRef.current = false;
      if (mounted.current) setCapturing(false);
    }
  };
  return { capturing, captureStill };
}

export function useCaptureSession(props: Session) {
  const { t } = useLocale();
  const nativeCamera = hasNativeCamera();
  const { access, setAccess, requestAccess } = useNativeCameraAccess(nativeCamera, props.active, props.page);
  const [frame, setFrame] = useState<Frame | null>(null);
  const cut = nextCutIndex(props.state);
  const onCapture = props.active && props.page === 15;
  const liveFrame = frame?.cut === cut && onCapture ? frame : null;
  const reasons = liveFrame?.reasons ?? ["missing" as const];
  const { capturing, captureStill } = useNativeCapture(props, cut, reasons, setFrame);
  useNativeFramePolling(nativeCamera && onCapture && access === "granted" && !capturing, cut, setFrame);
  useEffect(() => setFrame(null), [cut]);
  useEffect(() => { if (!onCapture) setFrame(null); }, [onCapture]);
  const shoot = () => {
    if (cut < 0) return;
    if (nativeCamera) { void captureStill(); return; }
    if (!liveFrame) return;
    props.dispatch({ type: "setShot", index: cut, path: liveFrame.path, warning: primaryReason(reasons) });
    setFrame(null);
    props.setNotice({ tone: "info", message: t(CUT_DONE_KEYS[cut] ?? "cut.frontDone") });
  };
  const passing = Boolean(liveFrame?.ready && frameCanPass(liveFrame.reasons));
  const manualHint = useShutter(onCapture && access === "granted" && !capturing, cut, passing, shoot);
  const inject = (nextReasons: readonly CaptureReason[]) => {
    const sample = listSamples().find((entry) => entry.id === "juri-frontal.png");
    if (!sample || !new File(toImageUri(sample.path)).exists) {
      setFrame(null);
      props.setNotice({ tone: "error", message: "시험 사진을 불러오지 못했어요." });
      return;
    }
    props.setNotice(null);
    setFrame({ cut, path: sample.path, reasons: nextReasons, ready: true });
  };
  return {
    access, setAccess, requestAccess, nativeCamera, capturing, reasons, manualHint, inject,
    hasFrame: nativeCamera ? !capturing : !!liveFrame, manual: shoot,
  };
}

export async function pickFrontShot(props: Session, current: () => boolean, locale: AppLocale = "ko"): Promise<boolean> {
  const path = await props.pickPhoto();
  if (!path) return false;
  if (!current()) {
    discardPhotoInput(path);
    return false;
  }
  return whileReadingPhoto(path, async () => {
    const measure = await measureFrontPhoto(path);
    if (!current()) return false;
    const reason = singlePhotoGuide(measure, locale);
    if (reason) {
      props.setNotice({ tone: "error", message: reason });
      return false;
    }
    props.dispatch({ type: "useFrontPhoto", path });
    props.setNotice(null);
    return true;
  });
}
