import type { MpwEngine } from "../../../lib/mpw/service";

export function mpwRecommendation(connected: Readonly<Record<MpwEngine, boolean>>) {
  if (connected.codex) return { engine: "codex", model: "gpt-6.2-sol" } as const;
  if (connected.claude) return { engine: "claude", model: "sonnet" } as const;
  if (connected.grok) return { engine: "grok", model: "grok-4.7" } as const;
  return null;
}

export function mpwModelLabels(t: (key: string) => string): Readonly<Record<string, string>> {
  return {
    "gpt-6.2-sol": t("mpw.modelNames.gpt62Sol"), "gpt-6.1-terra": t("mpw.modelNames.gpt61Terra"), "gpt-6.1-sol": t("mpw.modelNames.gpt61Sol"),
    "gpt-6-luna": t("mpw.modelNames.gpt6Luna"), "gpt-6-sol": t("mpw.modelNames.gpt6Sol"), "gpt-6-astra": t("mpw.modelNames.gpt6Astra"),
    "grok-4.7": t("mpw.modelNames.grok47"), "grok-4.6": t("mpw.modelNames.grok46"),
    "grok-4.5": t("mpw.modelNames.grok45"), "grok-4.3": t("mpw.modelNames.grok43"),
    sonnet: t("mpw.modelNames.sonnet55"), opus: t("mpw.modelNames.opus55"), fable: t("mpw.modelNames.fable"),
  };
}
