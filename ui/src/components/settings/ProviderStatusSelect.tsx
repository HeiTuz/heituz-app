// 060 — provider selector: one grouped dropdown replaces the 3-column provider grid and the 8-dot status strip.
// Status is information (dot + text), selection is the action; color is never the only signal.
import { useState } from "react";
import { CORE_PROVIDER_IDS, isCoreProviderId } from "../../generated/providers";
import { useLaneCatalog } from "../../hooks/useLaneCatalog";
import { deriveComfyDisplay, comfyDisplayMessageKey } from "../../lib/comfyDisplay";
import { useAppStore } from "../../store/useAppStore";
import { useProviderAvailability, type ProviderAvailability } from "../../hooks/useProviderAvailability";
import { Select, type SelectGroup } from "../controls/Select";
import { ApiDisabledModal } from "../ApiDisabledModal";
import type { Provider } from "../../types";
import { useI18n } from "../../i18n";
import { IS_DEV_UI } from "../../lib/devMode";
import { laneSelectable } from "../../lib/basicImageForm";
import { creditLaneLabel } from "../../lib/laneRows";
import { isDevLane, laneCapabilityOf } from "../../lib/modelRowChips";
import { Button, StatusMark, type StatusTone } from "../ui";

const CORE_PREFIX = "core:";

type CoreEntry = { value: Provider; provider: string; method: string };

const CORE_ENTRY_BY_ID: Record<Provider, CoreEntry> = {
  oauth: { value: "oauth", provider: "GPT", method: "OAuth" },
  api: { value: "api", provider: "GPT", method: "API" },
  grok: { value: "grok", provider: "Grok", method: "OAuth" },
  "grok-api": { value: "grok-api", provider: "Grok", method: "API" },
  agy: { value: "agy", provider: "Gemini", method: "agy" },
  "gemini-api": { value: "gemini-api", provider: "Gemini", method: "API" },
  atlascloud: { value: "atlascloud", provider: "Atlas Cloud", method: "API" },
  minimax: { value: "minimax", provider: "MiniMax", method: "API" },
  nai: { value: "nai", provider: "NovelAI", method: "API" },
  comfy: { value: "comfy", provider: "ComfyUI", method: "local" },
  // KIE and fal are named by the dictionary (`creditLaneLabel`); the entry only has to exist.
  kie: { value: "kie", provider: "", method: "" },
  fal: { value: "fal", provider: "", method: "" },
};
const CORE_ENTRIES: ReadonlyArray<CoreEntry> = CORE_PROVIDER_IDS.map((value) => CORE_ENTRY_BY_ID[value]);

type DotTone = "ok" | "warn" | "bad";

/** The tone of the line under the select, told with the shared status icon and word shapes as well as the dot colour. */
const LINE_TONE: Record<DotTone, StatusTone> = { ok: "done", warn: "warning", bad: "error" };

function Dot({ tone }: { tone: DotTone }) {
  return (
    <span
      className={`status-dot status-dot--${tone === "ok" ? "ok" : tone === "warn" ? "warn" : "bad"}`}
      aria-hidden="true"
    />
  );
}

function availabilityTone(state: ProviderAvailability): DotTone {
  if (state.ok) return "ok";
  return state.transient ? "warn" : "bad";
}

/**
 * The chip under the select. A development build says how the lane signs in ("OAuth", "API"); a product build says who pays for it
 * (the same words as the model list's billing chip), and nothing while the capability list has not said.
 */
function authChipText(
  t: (key: string) => string,
  core: CoreEntry | null,
  capabilities: Parameters<typeof laneCapabilityOf>[0],
): string {
  if (!core) return "";
  if (IS_DEV_UI) return core.value === "comfy" ? t("comfy.display.localMethod") : core.method;
  const billing = laneCapabilityOf(capabilities, core.value)?.billing;
  return billing === "subscription" ? t("capability.billing.subscription") : billing === "credits" ? t("capability.billing.credits") : "";
}

export function ProviderStatusSelect() {
  const { t } = useI18n();
  const provider = useAppStore((s) => s.provider);
  const setProvider = useAppStore((s) => s.setProvider);
  const availability = useProviderAvailability();
  const snapshot = useLaneCatalog();
  const comfyWorkflow = useAppStore((s) => s.comfyWorkflow);
  const comfyVideoWorkflow = useAppStore((s) => s.comfyVideoWorkflow);
  const comfyDisplay = deriveComfyDisplay(snapshot, { comfyWorkflow, comfyVideoWorkflow });
  const activeComfy = provider === "comfy";
  const comfyTone: DotTone = comfyDisplay.selectedAvailable ? "ok"
    : ["error", "disconnected", "selected-offline"].includes(comfyDisplay.code) ? "bad" : "warn";
  const capabilities = useAppStore((s) => s.modelCapabilities);
  // A product build lists no development lane (the API-key lanes, agy, NovelAI, ComfyUI, KIE: modelRowChips.PRODUCT_EXCLUDED_LANES);
  // the selected one stays so the trigger is never blank.
  const entries = IS_DEV_UI ? CORE_ENTRIES : CORE_ENTRIES.filter((entry) => entry.value === provider || !isDevLane(entry.value, capabilities));
  const [blocked, setBlocked] = useState<{ label: string; reason: string; hint?: string } | null>(null);

  const nameOf = (entry: CoreEntry): string => creditLaneLabel(entry.value, t, IS_DEV_UI) ?? entry.provider;
  // How the lane is signed in ("OAuth", "API") is a development fact: a product build names the lane and says who pays instead.
  const methodOf = (entry: CoreEntry): string => (entry.value === "comfy" ? t("comfy.display.localMethod") : IS_DEV_UI ? entry.method : "");
  const fullNameOf = (entry: CoreEntry): string => [nameOf(entry), methodOf(entry)].filter(Boolean).join(" ");

  const coreStatusText = (entry: CoreEntry): string => {
    const state = availability[entry.value];
    if (entry.value === "comfy") return activeComfy ? t(comfyDisplayMessageKey(comfyDisplay, snapshot)) : state.reason;
    return state.ok ? t("provider.statusReady") : state.reason;
  };

  const groups: SelectGroup<string>[] = [
    {
      label: t("model.coreProviders"),
      items: entries.map((entry) => {
        const state = availability[entry.value];
        return {
          value: `${CORE_PREFIX}${entry.value}`,
          disabled: !laneSelectable(entry.value),
          searchText: fullNameOf(entry),
          label: (
            <span className="provider-option">
              <Dot tone={entry.value === "comfy" && activeComfy ? comfyTone : availabilityTone(state)} />
              <span>{fullNameOf(entry)}</span>
            </span>
          ),
          sub: coreStatusText(entry),
        };
      }),
    },
  ];
  const selectedValue = `${CORE_PREFIX}${provider}`;
  const selectedCore = entries.find((entry) => entry.value === provider) ?? null;
  const selectedAvailability = selectedCore ? availability[selectedCore.value] : null;

  const isLocalComfy = selectedCore?.value === "comfy";
  const statusText = isLocalComfy
    ? t(comfyDisplayMessageKey(comfyDisplay, snapshot))
    : selectedCore
    ? coreStatusText(selectedCore)
    : t("provider.statusDisconnected");
  const statusTone: DotTone = isLocalComfy
    ? comfyTone
    : selectedAvailability
    ? availabilityTone(selectedAvailability)
    : "bad";
  const authText = authChipText(t, selectedCore, capabilities);
  const showActive = statusTone !== "bad" && !isLocalComfy;
  const retryStatus = selectedAvailability?.transient === "error" ? selectedAvailability.retry : undefined;

  const onChange = (value: string) => {
    if (!value.startsWith(CORE_PREFIX)) return;
    const next = value.slice(CORE_PREFIX.length);
    if (!isCoreProviderId(next)) return;
    const entry = CORE_ENTRIES.find((candidate) => candidate.value === next);
    const state = availability[next];
    // ComfyUI has no credential gate: selecting it must remain possible so
    // the user can reach the existing workflow manager and configure it.
    if (next === "comfy") {
      setProvider(next);
      return;
    }
    if (!state.ok && !state.transient) {
      setBlocked({ label: entry ? fullNameOf(entry) : next, reason: state.reason, hint: state.hint });
      return;
    }
    setProvider(next);
  };

  return (
    <div className="option-group provider-status-select" data-testid="provider-status-select">
      <div className="section-title">{t("provider.authTitle")}</div>
      <Select
        groups={groups}
        value={selectedValue}
        onChange={onChange}
        triggerSub={isLocalComfy ? "" : undefined}
        portal
        ariaLabel={t("provider.authTitle")}
        className="provider-status-select__select"
      />
      <div className="provider-status-line" data-tone={statusTone} role="status" aria-live="polite">
        <span className="provider-status-line__key">{t("provider.statusLineTitle")}:</span>
        <StatusMark tone={LINE_TONE[statusTone]} label={statusText} className="provider-status-line__value" />
        {retryStatus ? <Button variant="ghost" size="sm" className="settings-btn" onClick={retryStatus}>
          {t("provider.retryStatusCheck")}
        </Button> : null}
      </div>
      {isLocalComfy && snapshot.observedAt !== null ? <p className="provider-helper">{t("comfy.display.lastChecked", { time: new Date(snapshot.observedAt).toLocaleTimeString() })}</p> : null}
      {isLocalComfy && comfyDisplay.code === "selected-missing" && snapshot.catalog?.comfy?.status === "disconnected"
        ? <p className="provider-helper">{t("comfy.statusOffline")}</p> : null}
      {authText || showActive ? (
        <div className="provider-auth-chip" title={t(isLocalComfy ? "comfy.display.localMethod" : IS_DEV_UI ? "provider.authMethodTitle" : "provider.usageSourceTitle")}>
          {authText ? <span>{authText}</span> : null}
          {showActive ? <StatusMark tone="done" label={t("provider.authActive")} className="provider-auth-chip__state" /> : null}
        </div>
      ) : null}
      <ApiDisabledModal
        open={!!blocked}
        providerLabel={blocked?.label ?? ""}
        reason={blocked?.reason ?? ""}
        hint={blocked?.hint}
        onClose={() => setBlocked(null)}
      />
    </div>
  );
}
