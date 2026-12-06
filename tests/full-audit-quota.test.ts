import assert from "node:assert/strict";
import test from "node:test";
import { loadUiModule } from "./_renderUi.ts";

test("SET-01 account cards render usage only for their current identity", async () => {
  const { render } = await loadUiModule<{ render(email: string): string }>(`
    import { renderToStaticMarkup } from "react-dom/server";
    import { ImageAccountConnections } from "./ui/src/components/settings/MpwAccountConnections";
    export function render(email) {
      const quota = { loading: false, refreshQuota: async () => {}, data: {
        codex: { provider: "codex", authenticated: true, account: { email },
          windows: [{ label: "AUDIT_USAGE_WINDOW", percent: 100 }] },
      } };
      return renderToStaticMarkup(<ImageAccountConnections quota={quota} />);
    }
  `, [{
    name: "quota-account-inputs",
    setup(build) {
      const inputs: Record<string, string> = {
        useAccountViews: `export const useAccountViews = () => ({
          chatgpt: { id: "chatgpt", status: "connected", problem: null, email: "current@example.invalid" },
          grok: { id: "grok", status: "not_connected", problem: "login_required" },
        });`,
        useUserCliStatus: `export const useUserCliStatus = () => ({
          statuses: {}, failed: false, loading: false, recheck: async () => {},
        });`,
        mpwStore: `export const useMpwStore = () => ({
          phase: "idle", connected: { claude: false }, refresh: async () => {},
        });`,
      };
      build.onResolve({ filter: /\/(useAccountViews|useUserCliStatus|mpwStore)$/ }, (args) => ({
        path: args.path.split("/").pop() ?? "", namespace: "quota-input",
      }));
      build.onLoad({ filter: /.*/, namespace: "quota-input" }, (args) => ({
        loader: "js", contents: inputs[args.path],
      }));
    },
  }]);
  assert.doesNotMatch(render("previous@example.invalid"), /AUDIT_USAGE_WINDOW|data-problem="limit_reached"/);
  assert.match(render("CURRENT@example.invalid"), /AUDIT_USAGE_WINDOW/);
  assert.match(render("current@example.invalid"), /data-problem="limit_reached"/);
});
