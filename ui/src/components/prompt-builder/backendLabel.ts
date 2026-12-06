import { IS_DEV_UI } from "../../lib/devMode";
import type { PromptBuilderBackend } from "../../store/promptBuilderStore";

type Translate = (key: string) => string;

/** Backends the product does not offer: they run on an API key, which only a development build has. */
const KEY_BACKENDS: ReadonlySet<PromptBuilderBackend> = new Set(["api", "grok-api"]);

/** The backend options a build lists. A product build leaves out the API-key ones; the selected option stays so the select is never blank. */
export function backendOptionsForBuild(options: readonly PromptBuilderBackend[], selected: PromptBuilderBackend, devUi: boolean = IS_DEV_UI): PromptBuilderBackend[] {
  return devUi ? [...options] : options.filter((option) => option === selected || !KEY_BACKENDS.has(option));
}

/** The name of a prompt builder backend. A product build names the account ("ChatGPT account"), not the route ("GPT OAuth"). */
export function backendLabel(backend: PromptBuilderBackend, t: Translate, devUi: boolean = IS_DEV_UI): string {
  if (backend === "auto") return t("promptBuilder.backends.auto");
  if (backend === "oauth") return t(devUi ? "promptBuilder.backends.oauth" : "promptBuilder.backends.oauthProduct");
  if (backend === "grok") return t("promptBuilder.backends.grok");
  if (backend === "api") return t("promptBuilder.backends.api");
  return t("promptBuilder.backends.grokApi");
}
