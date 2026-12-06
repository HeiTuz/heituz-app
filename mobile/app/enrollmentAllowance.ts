// 시험 앱의 기기 단위 등록 지원. 운영 한도와 과금 정책은 서버에서 정한다.
export type SheetKind = "face" | "body";
export type SupportUsed = Record<SheetKind, number>;
const limits: SupportUsed = { face: 1, body: 0 };
const trialPrice = 8;

export function enrollmentQuote(kind: SheetKind, used: SupportUsed, balance: number) {
  const remaining = Math.max(0, limits[kind] - used[kind]);
  const amount = remaining ? 0 : trialPrice;
  return { remaining, amount, enough: balance >= amount };
}
import type { TrialAccount } from "./trialCloud";


type SupportMarkers = {
  exists(kind: SheetKind, slot: number): boolean;
  write(kind: SheetKind, slot: number): void;
};
export type SupportSnapshot = { used: SupportUsed; error: string | null };
const kinds: readonly SheetKind[] = ["face", "body"];

function readUsed(markers: SupportMarkers, kind: SheetKind) {
  for (let slot = limits[kind]; slot > 0; slot -= 1) {
    if (markers.exists(kind, slot)) return slot;
  }
  return 0;
}

export const supportSaveError = "등록 시트는 만들었지만 지원 사용 기록을 기기에 저장하지 못했어요.";

function createSupportUsage(markers: SupportMarkers, publish: (snapshot: SupportSnapshot) => void) {
  const stored = { face: readUsed(markers, "face"), body: readUsed(markers, "body") };
  const used = { ...stored };
  function save() {
    try {
      for (const kind of kinds) {
        while (stored[kind] < used[kind]) {
          const slot = stored[kind] + 1;
          markers.write(kind, slot);
          stored[kind] = slot;
        }
      }
      publish({ used: { ...used }, error: null });
      return true;
    } catch {
      publish({ used: { ...used }, error: supportSaveError });
      return false;
    }
  }
  return {
    used,
    consume(kind: SheetKind) {
      used[kind] += 1;
      save();
    },
    save,
  };
}

export function createEnrollmentAllowance(
  markers: SupportMarkers,
  getAccount: () => TrialAccount,
  setAccount: (update: (account: TrialAccount) => TrialAccount) => void,
  publish: (snapshot: SupportSnapshot) => void,
) {
  const support = createSupportUsage(markers, publish);
  let busy = false;
  function quote(kind: SheetKind) {
    return enrollmentQuote(kind, support.used, getAccount().credits);
  }
  function reserve(kind: SheetKind) {
    const account = getAccount();
    const { enough, amount } = quote(kind);
    if (busy || !account.method || !account.agreed || !enough) return null;
    busy = true;
    if (amount) setAccount((current) => ({ ...current, credits: current.credits - amount }));
    let settled = false;
    return {
      finish(success: boolean) {
        if (settled) return;
        settled = true;
        busy = false;
        if (success && !amount) support.consume(kind);
        if (!success && amount) setAccount((current) => ({ ...current, credits: current.credits + amount }));
      },
    };
  }
  return { quote, reserve, initialUsed: { ...support.used }, retrySupportSave: support.save };
}
