import { useCallback, useRef, useState } from "react";
import { File, Paths } from "expo-file-system";
import { initialAccount, type TrialAccount } from "./trialCloud";
import { createEnrollmentAllowance, enrollmentQuote, type SheetKind, type SupportSnapshot } from "./enrollmentAllowance";

function trialAccountAtLaunch(): TrialAccount {
  const channel = process.env.EXPO_PUBLIC_HEITUZ_SUBSCRIPTION;
  if (channel === "web" || channel === "play" || channel === "app_store") {
    return { ...initialAccount, method: "apple", agreed: true, subscription: { channel, tier: "starter" } };
  }
  return initialAccount;
}

// 이미지와 분리한 완료 표시만 보관한다. 촬영 컷이나 등록 얼굴을 지워도 지원 사용 기록은 남는다.
function marker(kind: SheetKind, slot: number) {
  return new File(Paths.document, `trial-enroll-${kind}-${slot}.used`);
}

export type TrialWallet = ReturnType<typeof useTrialWallet>;

export function useTrialWallet() {
  const [account, renderAccount] = useState(trialAccountAtLaunch);
  const liveAccount = useRef(account);
  const setAccount = useCallback((update: (current: TrialAccount) => TrialAccount) => {
    liveAccount.current = update(liveAccount.current);
    renderAccount(liveAccount.current);
  }, []);
  const [support, renderSupport] = useState<SupportSnapshot | null>(null);
  const [allowance] = useState(() => createEnrollmentAllowance({
    exists: (kind, slot) => marker(kind, slot).exists,
    write: (kind, slot) => marker(kind, slot).writeSync("1"),
  }, () => liveAccount.current, setAccount, renderSupport));
  return {
    account, setAccount, liveAccount,
    quote: (kind: SheetKind) => enrollmentQuote(kind, support?.used ?? allowance.initialUsed, account.credits),
    reserve: allowance.reserve,
    error: support?.error ?? null,
    retrySupportSave: allowance.retrySupportSave,
  };
}
