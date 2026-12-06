import type { Subscription } from "./trialPurchase";
// Local data for the simulator's trial flows. It does not send requests.
export const MOBILE_STYLE_RATIOS = ["1:1", "3:2", "2:3", "4:3", "3:4", "16:9", "9:16"] as const;
export type TrialRatio = typeof MOBILE_STYLE_RATIOS[number];
export type TrialAccount = {
  method: "apple" | "google" | null;
  agreed: boolean;
  credits: number;
  freeUsed: boolean;
  freeDay?: string;
  subscription?: Subscription;
};
export const initialAccount: TrialAccount = { method: null, agreed: false, credits: 0, freeUsed: false };

export type TrialPayment = "included" | "credits";

const DAY_MS = 24 * 60 * 60 * 1000;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

export function trialDay(now: Date) {
  return new Date(now.getTime() + KST_OFFSET_MS).toISOString().slice(0, 10);
}

export function nextTrialDayDelay(now: Date) {
  const localTime = now.getTime() + KST_OFFSET_MS;
  return (Math.floor(localTime / DAY_MS) + 1) * DAY_MS - localTime;
}

export function isCurrentTrialQuote(quotedAt: Date, now: Date) {
  return trialDay(quotedAt) === trialDay(now);
}

function includedSource(account: TrialAccount, day: string) {
  if (!account.freeUsed || (account.freeDay && account.freeDay !== day)) return "daily";
  return "credits";
}

export function previewOffer(account: TrialAccount, ratio: TrialRatio, payment: TrialPayment = "included", now = new Date()) {
  const source = payment === "credits" ? "credits" : includedSource(account, trialDay(now));
  const free = source !== "credits";
  const amount = free ? 0 : ratio === "9:16" ? 12 : 8;
  return { free, amount, enough: account.credits >= amount, source };
}

export function trialOptions(account: TrialAccount, ratio: TrialRatio, quotedAt: Date) {
  return {
    offer: previewOffer(account, ratio, "included", quotedAt),
    paidOffer: previewOffer(account, ratio, "credits", quotedAt),
  };
}

export function createTrialResult(account: TrialAccount, ratio: TrialRatio, photoPath: string,
  payment: TrialPayment = "included", now = new Date()) {
  if (!account.method || !account.agreed || !photoPath) return null;
  const offer = previewOffer(account, ratio, payment, now);
  if (!offer.enough) return null;
  const next = { ...account };
  if (offer.source === "daily") {
    next.freeUsed = true;
    next.freeDay = trialDay(now);
  } else {
    next.credits -= offer.amount;
  }
  return { path: photoPath, account: next };
}

/** 활성 구독이 없고 오늘의 1장으로 정산한 요청만 표시한다. */
export function shouldWatermark(isSubscriber: boolean, usesDaily: boolean) {
  return !isSubscriber && usesDaily;
}

export type TrialReservation = {
  photoPath: string;
  watermarked: boolean;
  charged: TrialAccount;
  restore: TrialAccount;
};

export function reserveTrial(account: TrialAccount, ratio: TrialRatio, photoPath: string,
  payment: TrialPayment, now: Date): TrialReservation | null {
  const ready = createTrialResult(account, ratio, photoPath, payment, now);
  if (!ready) return null;
  const usesDaily = previewOffer(account, ratio, payment, now).source === "daily";
  return {
    photoPath,
    watermarked: shouldWatermark(account.subscription != null, usesDaily),
    charged: ready.account,
    restore: account,
  };
}

export function undoTrialCharge(current: TrialAccount, reservation: TrialReservation): TrialAccount {
  const spent = reservation.restore.credits - reservation.charged.credits;
  const dailyTaken = reservation.charged.freeUsed !== reservation.restore.freeUsed
    || reservation.charged.freeDay !== reservation.restore.freeDay;
  return {
    ...current,
    credits: current.credits + Math.max(0, spent),
    freeUsed: dailyTaken ? reservation.restore.freeUsed : current.freeUsed,
    freeDay: dailyTaken ? reservation.restore.freeDay : current.freeDay,
  };
}
