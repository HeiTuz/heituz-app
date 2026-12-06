import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { runInNewContext } from "node:vm";
import { createInAppSettings } from "../desktop/lib/inapp-settings.mjs";
import { settingsText } from "../desktop/lib/settings-text.mjs";

it("D01: 문서 복구 안내와 재시도를 표시하고 서버 재시작 없이 문서를 다시 요청한다", async () => {
  const source = readFileSync(new URL("../desktop/pages/loading.js", import.meta.url), "utf8");
  for (const locale of ["en", "ko", "zh-Hans", "zh-Hant"]) {
    const listeners = new Map<string, () => void>();
    const elements = new Map<string, { textContent: unknown; hidden: boolean; addEventListener: (event: string, callback: () => void) => void }>();
    for (const id of ["tag", "detail", "error", "actions", "restart", "logs", "settings", "foot"]) {
      elements.set(id, { textContent: "", hidden: true, addEventListener: (_event, callback) => { listeners.set(id, callback); } });
    }
    let restarted = 0;
    let destination = "";
    const url = "http://127.0.0.1:47333/";
    await runInNewContext(source.replace("void init();", "init();"), {
      URLSearchParams,
      document: { documentElement: { dataset: {} }, querySelector: () => ({ dataset: {} }), getElementById: (id: string) => elements.get(id) },
      window: {
        location: { search: "?reason=document-load-failure", replace: (target: string) => { destination = target; } },
        imggen2Desktop: {
          getSettingsText: async () => settingsText(locale), onStatus: () => undefined,
          getSettings: async () => ({}), getInfo: async () => ({}), getStatus: async () => ({ state: "running", url }),
          restartServer: () => { restarted += 1; },
        },
      },
    });
    for (const id of ["tag", "restart"]) {
      const label = elements.get(id)?.textContent;
      assert.equal(typeof label, "string", `${locale}:${id}`);
      assert.ok(String(label).trim().length > 0, `${locale}:${id}`);
    }
    assert.equal(elements.get("actions")?.hidden, false);
    const retry = listeners.get("restart");
    assert.ok(retry);
    retry();
    assert.equal(destination, url);
    assert.equal(restarted, 0);
  }
});

it("D02: 문서 실패 복구에서는 네이티브 설정을 열고 일반 로딩에서는 요청을 보관한다", () => {
  for (const search of ["", "?reason=starting", "?reason=document-load-failure"]) {
    let native = 0;
    const sent: string[] = [];
    const settings = createInAppSettings({
      getServerUrl: () => "http://127.0.0.1:47333",
      showMain: () => ({ webContents: {
        getURL: () => `file:///app/desktop/pages/loading.html${search}`,
        send: (channel: string) => sent.push(channel),
      } }),
      showNative: () => { native += 1; },
      now: () => 1_000,
    });
    settings.actions.openSettings();
    const recovery = search === "?reason=document-load-failure";
    assert.equal(native, recovery ? 1 : 0, search);
    assert.deepEqual(sent, []);
    assert.equal(settings.claim(), !recovery, search);
  }
});
