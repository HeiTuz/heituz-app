import { useEffect, useRef, useState } from "react";
import { trialPurchase, type Store } from "./trialPurchase";
import { recordTrialMake } from "./captureTrafficProbe";
import { AppState } from "react-native";
import type { TrialWallet } from "./trialWallet";
import { isCurrentTrialQuote, nextTrialDayDelay, reserveTrial, trialOptions, undoTrialCharge,
  type TrialAccount, type TrialPayment, type TrialRatio, type TrialReservation } from "./trialCloud";
import type { FeedCard } from "./presetFeedCore";
import {
  afterSignupConsent, consentInvitesFace, initialFacePrompt, shouldOfferFaceCard, skipFacePrompt,
  type FacePrompt,
} from "./faceModel";
import {
  beginGeneration, generationDelayMs, generationOutputError, generationProgress, generationWaitHint, markGenerationCompleted, outputFollowup,
  type TrialGeneration,
} from "./trialGeneration";
import { createTrialOutput } from "./trialOutput";
import { usePhotoInput } from "./photoInputLifetime";

export type TrialPage = 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17 | 18;

function useTrialClock() {
  const [quotedAt, setQuotedAt] = useState(() => new Date());

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      clearTimeout(timer);
      const now = new Date();
      setQuotedAt(now);
      timer = setTimeout(refresh, nextTrialDayDelay(now));
    };
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") refresh();
    });
    refresh();
    return () => {
      clearTimeout(timer);
      subscription.remove();
    };
  }, []);

  const currentQuoteTime = () => {
    const now = new Date();
    if (isCurrentTrialQuote(quotedAt, now)) return now;
    setQuotedAt(now);
    return null;
  };
  return { quotedAt, currentQuoteTime };
}

function useTrialPages() {
  const [pages, setPages] = useState<TrialPage[]>([]);
  const open = (next: TrialPage) => setPages((previous) => previous.at(-1) === next ? previous : [...previous, next]);
  const back = () => setPages((previous) => previous.slice(0, -1));
  const replace = (next: TrialPage) => setPages((previous) => [...previous.slice(0, -1), next]);
  return { page: pages.at(-1), pages, setPages, open, back, replace };
}

function useGenerationWait(
  pending: boolean,
  saveResult: (path: string, watermarked: boolean) => void,
  making: { current: boolean },
  generation: { current: TrialGeneration | null },
  reservation: { current: TrialReservation | null },
  setPending: (pending: boolean) => void,
  setElapsedSeconds: (seconds: number) => void,
  setWaitHint: (hint: string) => void,
  setAccount: (update: (current: TrialAccount) => TrialAccount) => void,
  setOutputError: (message: string | null) => void,
  outputTask: { current: Promise<string> | null },
  applied: { current: boolean },
) {
  const saveRef = useRef(saveResult);
  const alive = useRef(true);
  saveRef.current = saveResult;
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => {
    if (!pending) return undefined;
    return watchTrialOutput({ making, generation, reservation, setPending, setElapsedSeconds, setWaitHint, setAccount, setOutputError, saveRef, alive, outputTask, applied });
  }, [alive, applied, generation, making, outputTask, pending, reservation, saveRef, setAccount, setElapsedSeconds, setOutputError, setPending, setWaitHint]);
}

type OutputWatch = {
  making: { current: boolean };
  generation: { current: TrialGeneration | null };
  reservation: { current: TrialReservation | null };
  setPending: (pending: boolean) => void;
  setElapsedSeconds: (seconds: number) => void;
  setWaitHint: (hint: string) => void;
  setAccount: (update: (current: TrialAccount) => TrialAccount) => void;
  setOutputError: (message: string | null) => void;
  saveRef: { current: (path: string, watermarked: boolean) => void };
  alive: { current: boolean };
  outputTask: { current: Promise<string> | null };
  applied: { current: boolean };
};

function watchTrialOutput(watch: OutputWatch) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const pump = () => pumpTrialOutput(watch, () => stopped, (delay) => { timer = setTimeout(pump, delay); });
  const subscription = AppState.addEventListener("change", (state) => {
    if (state !== "active" || stopped) return;
    clearTimeout(timer);
    pump();
  });
  pump();
  return () => {
    stopped = true;
    clearTimeout(timer);
    subscription.remove();
  };
}

function pumpTrialOutput(watch: OutputWatch, stopped: () => boolean, schedule: (delay: number) => void) {
  const run = watch.generation.current;
  if (!run || stopped()) return;
  const followup = outputFollowup(run.completed, watch.applied.current, watch.outputTask.current !== null);
  if (followup === "done") return;
  if (followup === "reattach") {
    void watch.outputTask.current?.then(
      (path) => commitTrialOutput(watch, watch.reservation.current, path),
      () => commitTrialOutput(watch, watch.reservation.current, ""),
    );
    return;
  }
  const progress = generationProgress(run, Date.now());
  watch.setElapsedSeconds(progress.elapsedSeconds);
  watch.setWaitHint(progress.waitHint);
  if (!progress.complete) {
    schedule(Math.min(1_000, Math.max(0, run.dueAt - Date.now())));
    return;
  }
  watch.generation.current = markGenerationCompleted(run);
  const reserved = watch.reservation.current;
  if (!reserved) return;
  const task = createTrialOutput(reserved.photoPath, reserved.watermarked);
  watch.outputTask.current = task;
  void task.then(
    (path) => commitTrialOutput(watch, reserved, path),
    () => commitTrialOutput(watch, reserved, ""),
  );
}

function commitTrialOutput(watch: OutputWatch, reserved: TrialReservation | null, path: string) {
  if (!reserved || !watch.alive.current || watch.applied.current) return;
  watch.applied.current = true;
  watch.making.current = false;
  watch.setPending(false);
  if (!path) {
    watch.setAccount((current) => undoTrialCharge(current, reserved));
    watch.setOutputError(generationOutputError);
    return;
  }
  watch.setOutputError(null);
  watch.saveRef.current(path, reserved.watermarked);
}

export function useTrialNavigation(saveResult: (path: string, watermarked: boolean) => void, enrolled: boolean, wallet: TrialWallet) {
  const { quotedAt, currentQuoteTime } = useTrialClock();
  const { page, pages, setPages, open, back, replace } = useTrialPages();
  const [style, setStyle] = useState<FeedCard | null>(null);
  const [input, selectInput] = useState<string | null>(null);
  usePhotoInput(input);
  const [ratio, setRatio] = useState<TrialRatio>("3:4");
  const { account, setAccount } = wallet;
  const [pending, setPending] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [waitHint, setWaitHint] = useState(generationWaitHint);
  const [outputError, setOutputError] = useState<string | null>(null);
  const making = useRef(false);
  const generation = useRef<TrialGeneration | null>(null);
  const reservation = useRef<TrialReservation | null>(null);
  usePhotoInput(pending ? reservation.current?.photoPath : null);
  const outputTask = useRef<Promise<string> | null>(null);
  const applied = useRef(false);
  useGenerationWait(pending, saveResult, making, generation, reservation, setPending, setElapsedSeconds, setWaitHint, setAccount, setOutputError, outputTask, applied);

  const facePrompt = useFacePrompt(enrolled);
  const requireAccount = () => {
    if (account.method && account.agreed) return true;
    open(account.method ? 12 : 11);
    return false;
  };

  const make = (path: string, payment: TrialPayment = "included") => {
    recordTrialMake();
    const now = currentQuoteTime();
    if (!now || !path || making.current || !requireAccount()) return;
    const reserved = reserveTrial(wallet.liveAccount.current, ratio, path, payment, now);
    if (!reserved) return open(9);
    making.current = true;
    generation.current = beginGeneration(Date.now(), generationDelayMs(process.env.EXPO_PUBLIC_HEITUZ_SLOW_TRIAL));
    reservation.current = reserved;
    outputTask.current = null;
    applied.current = false;
    setOutputError(null);
    setElapsedSeconds(0);
    setWaitHint(generationWaitHint);
    setPending(true);
    setAccount(() => reserved.charged);
  };

  const accountActions = useAccountActions(setAccount, replace, back, facePrompt);

  return { page, pages, setPages, open, back, style, setStyle, input, selectInput, ratio, setRatio,
    account, ...trialOptions(account, ratio, quotedAt),
    requireFaceAccount: requireAccount, pending, elapsedSeconds, waitHint, outputError, make, ...accountActions };
}

function useAccountActions(
  setAccount: (update: (current: TrialAccount) => TrialAccount) => void,
  replace: (next: TrialPage) => void,
  back: () => void,
  face: ReturnType<typeof useFacePrompt>,
) {
  return {
    signIn: (method: "apple" | "google") => {
      face.beginSignup();
      setAccount((current) => ({ ...current, method }));
      replace(12);
    },
    consent: () => {
      setAccount((current) => ({ ...current, agreed: true }));
      const invite = face.acceptConsent();
      if (invite) replace(14);
      else back();
      return invite;
    },
    purchase: (id: string, store: Store) => {
      setAccount((current) => trialPurchase(current, store, id));
      back();
    },
    noteManualConsent: face.noteManualConsent,
    skipFace: face.skip,
    offerFaceCard: face.offerCard,
  };
}

function useFacePrompt(enrolled: boolean) {
  const [prompt, setPrompt] = useState(initialFacePrompt);
  const signup = useRef(false);
  return {
    beginSignup: () => { signup.current = true; },
    noteManualConsent: () => { signup.current = false; },
    acceptConsent: () => {
      const invite = consentInvitesFace({ ...prompt, enrolled }, signup.current);
      signup.current = false;
      if (invite) setPrompt(afterSignupConsent(prompt));
      return invite;
    },
    skip: () => setPrompt((current: FacePrompt) => skipFacePrompt(current)),
    offerCard: () => shouldOfferFaceCard({ ...prompt, enrolled }),
  };
}
