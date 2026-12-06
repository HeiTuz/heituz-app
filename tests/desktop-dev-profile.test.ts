import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEV_APP_NAME, DEV_PORT, devProfile, devSettingsPatch } from "../desktop/lib/dev-profile.mjs";
import { DEFAULT_PORT } from "../desktop/lib/settings.mjs";

const appDataDir = "/Users/someone/Library/Application Support";

describe("desktop dev profile", () => {
  it("separates a development checkout from the installed app by name, data folder and port", () => {
    const profile = devProfile({ isPackaged: false, offlinePreview: false, appDataDir, env: {} });
    assert.deepEqual(profile, { name: DEV_APP_NAME, configDir: `${appDataDir}/${DEV_APP_NAME}/data`, port: DEV_PORT });
    assert.notEqual(DEV_PORT, DEFAULT_PORT);
  });

  it("leaves packaged builds and the offline preview alone", () => {
    assert.equal(devProfile({ isPackaged: true, offlinePreview: false, appDataDir, env: {} }), null);
    assert.equal(devProfile({ isPackaged: false, offlinePreview: true, appDataDir, env: {} }), null);
  });

  it("honours an explicit IMGGEN2_CONFIG_DIR", () => {
    assert.equal(devProfile({ isPackaged: false, offlinePreview: false, appDataDir, env: { IMGGEN2_CONFIG_DIR: "/tmp/x" } })?.configDir, "/tmp/x");
  });

  it("moves only defaults: a port or folder the developer chose stays", () => {
    const profile = devProfile({ isPackaged: false, offlinePreview: false, appDataDir, env: {} });
    assert.deepEqual(devSettingsPatch({ port: DEFAULT_PORT, configDir: "" }, profile, DEFAULT_PORT), { port: DEV_PORT, configDir: profile?.configDir });
    assert.equal(devSettingsPatch({ port: 50000, configDir: "/mine" }, profile, DEFAULT_PORT), null);
    assert.equal(devSettingsPatch({ port: DEFAULT_PORT, configDir: "" }, null, DEFAULT_PORT), null);
  });
});
