import { useEffect, useState } from "react";
import { useLaneCooldownState } from "../../lib/laneCooldownUi";
import { useI18n } from "../../i18n";

export function useLaneCooldown(provider: string): number {
  const until = useLaneCooldownState((state) => state.until[provider] ?? 0);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const remaining = until - Date.now();
    if (remaining <= 0) return;
    const timer = window.setTimeout(() => setTick((value) => value + 1), Math.min(remaining + 1, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [until, tick]);
  return Math.max(0, until - Date.now());
}

export function LaneCooldownNotice({ remaining }: { readonly remaining: number }) {
  const { t } = useI18n();
  return remaining > 0 ? <p role="status" className="option-help">{t("imageLane.cooldown", { minutes: Math.max(1, Math.ceil(remaining / 60_000)) })}</p> : null;
}
