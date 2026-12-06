import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultLocalFeedDir, resolveLocalFeedChannel, startLocalFeedServer } from "../desktop/lib/local-feed.mjs";
import { createUpdaterController } from "../desktop/lib/updater.mjs";

const dir = mkdtempSync(join(tmpdir(), "imggen2-feed-"));
writeFileSync(join(dir, "latest-mac.yml"), "version: 3.26.2-local.1\n");
writeFileSync(join(dir, "HeiTuz-3.26.2-local.1-mac-arm64.zip"), "zip-bytes");
writeFileSync(join(dir, "secret.txt"), "nope");
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

describe("local update feed", () => {
  it("is a channel only when the feed folder has a manifest", () => {
    assert.deepEqual(resolveLocalFeedChannel({ env: { IMGGEN2_UPDATE_FEED_DIR: dir } }), { kind: "local-feed", dir });
    assert.equal(resolveLocalFeedChannel({ env: {}, home: "/nowhere", exists: () => false }), null);
    assert.equal(defaultLocalFeedDir("/Users/x"), "/Users/x/HeiTuz-releases/feed");
  });

  it("reads a separate folder per edition", () => {
    assert.equal(defaultLocalFeedDir("/Users/x", "development"), "/Users/x/HeiTuz-releases/feed-development");
    const exists = (path: unknown) => path === "/Users/x/HeiTuz-releases/feed-development/latest-mac.yml";
    assert.deepEqual(resolveLocalFeedChannel({ env: {}, home: "/Users/x", exists, distribution: "development" }), { kind: "local-feed", dir: "/Users/x/HeiTuz-releases/feed-development" });
    assert.equal(resolveLocalFeedChannel({ env: {}, home: "/Users/x", exists, distribution: "product" }), null);
  });

  it("serves the manifest and release archives on loopback and nothing else", async () => {
    const feed = await startLocalFeedServer(dir);
    try {
      assert.match(feed.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
      const yml = await fetch(`${feed.url}latest-mac.yml`);
      assert.equal(yml.status, 200);
      assert.equal(await yml.text(), "version: 3.26.2-local.1\n");
      assert.equal(await (await fetch(`${feed.url}HeiTuz-3.26.2-local.1-mac-arm64.zip`)).text(), "zip-bytes");
      for (const path of ["secret.txt", "..%2Fsecret.txt", "%2E%2E/latest-mac.yml/..", "missing-mac-arm64.zip"]) {
        assert.equal((await fetch(`${feed.url}${path}`)).status, 404, path);
      }
    } finally {
      await feed.close();
    }
  });

  it("points the updater at the served feed when the channel is local", async () => {
    class FakeUpdater extends EventEmitter { autoDownload = true; autoInstallOnAppQuit = true; feeds: unknown[] = []; setFeedURL(value: unknown) { this.feeds.push(value); } }
    const updater = new FakeUpdater();
    const app = Object.assign(new EventEmitter(), { isPackaged: true, getVersion: () => "3.26.2-local.1", exit() {} });
    const controller = await createUpdaterController({
      app, dialog: {}, prepareForInstall: async () => {}, platform: "darwin", arch: "arm64", env: {},
      logger: { info() {}, error() {} }, loadUpdater: async () => ({ autoUpdater: updater }),
      updateChannel: { kind: "local-feed", dir }, startFeed: async () => ({ url: "http://127.0.0.1:1/", close: async () => {} }),
    });
    assert.deepEqual(updater.feeds, [{ provider: "generic", url: "http://127.0.0.1:1/" }]);
    assert.equal(controller.snapshot().active, true);
    controller.dispose();
  });
});
