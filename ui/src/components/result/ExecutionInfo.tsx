import { useEffect, useState } from "react";
import { useI18n } from "../../i18n";
import { getResultOrigin, type ResultOrigin } from "../../lib/api-results";
import { getRunByRequestId } from "../../lib/api-runs";
import { billingFactLabel } from "../../lib/capabilityFacts";
import { IS_DEV_UI } from "../../lib/devMode";
import { settingsRowsOf } from "../../lib/formFieldLabel";
import { capabilityForSelection } from "../../lib/modelCapabilitySelectors";
import { useAppStore } from "../../store/useAppStore";
import type { GenerateItem } from "../../types";

/**
 * "Execution info" of a result, in the details dialog: where the setup comes from, the template and its version, who paid, the
 * values the run was made with (the user's own prompt, never the text MPW refined) and, in development builds, the plan's hash.
 * Read from the run behind the result; a result that records none shows nothing here.
 */

interface Loaded {
  readonly origin: ResultOrigin | null;
  readonly planHash: string | null;
}

async function load(item: GenerateItem): Promise<Loaded> {
  const origin = item.filename ? await getResultOrigin(item.filename).catch(() => null) : null;
  const run = IS_DEV_UI && item.requestId ? await getRunByRequestId(item.requestId).catch(() => null) : null;
  return { origin, planHash: run?.planHash?.slice(0, 12) ?? null };
}

export function ExecutionInfo({ item }: { item: GenerateItem }) {
  const { t } = useI18n();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const capabilities = useAppStore((state) => state.modelCapabilities);
  const defaultLane = useAppStore((state) => state.provider);
  useEffect(() => {
    let alive = true;
    void load(item).then((value) => { if (alive) setLoaded(value); });
    return () => { alive = false; };
  }, [item]);
  const origin = loaded?.origin;
  if (!origin?.bindings) return null;
  const capability = capabilities && item.model ? capabilityForSelection(capabilities, { provider: item.provider, model: item.model, imageToolModel: item.imageToolModel }, defaultLane) : undefined;
  return (
    <section className="metadata-modal__section metadata-modal__section--compact" aria-label={t("metadata.sections.execution")}>
      <h4>{t("metadata.sections.execution")}</h4>
      <dl>
        <div className="metadata-modal__row metadata-modal__row--compact"><dt>{t("metadata.fields.origin")}</dt><dd><span>{t(origin.source === "sidecar" ? "metadata.origin.sidecar" : "metadata.origin.ledger")}</span></dd></div>
        {origin.template ? <div className="metadata-modal__row metadata-modal__row--compact"><dt>{t("metadata.fields.template")}</dt><dd><span>{origin.template}</span></dd></div> : null}
        {capability ? <div className="metadata-modal__row metadata-modal__row--compact"><dt>{t("capability.fact.billing")}</dt><dd><span>{billingFactLabel(t, capability.billing)}</span></dd></div> : null}
        {loaded?.planHash ? <div className="metadata-modal__row metadata-modal__row--compact"><dt>{t("polish.planHash")}</dt><dd><span>{loaded.planHash}</span></dd></div> : null}
      </dl>
      <dl className="metadata-modal__bindings" aria-label={t("metadata.fields.bindings")}>
        {settingsRowsOf(t, origin.bindings).map((row) => (
          <div className="metadata-modal__row metadata-modal__row--compact" key={row.label}><dt>{row.label}</dt><dd><span>{row.value}</span></dd></div>
        ))}
      </dl>
    </section>
  );
}
