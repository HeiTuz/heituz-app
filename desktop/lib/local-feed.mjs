import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { basename, join } from "node:path";

/**
 * The local update channel: a folder that scripts/release/build-local.sh fills with
 * HeiTuz-<version>-mac-arm64.zip and latest-mac.yml. It exists only on a machine that builds its own
 * releases; without the folder the app has no channel and the updater stays off, as before.
 */
export function defaultLocalFeedDir(home = homedir(), distribution = "product") {
  // Editions never update each other: each reads its own folder.
  return join(home, "HeiTuz-releases", distribution === "development" ? "feed-development" : "feed");
}

export function resolveLocalFeedChannel({ env = process.env, home = homedir(), exists = existsSync, distribution = "product" } = {}) {
  const dir = env.IMGGEN2_UPDATE_FEED_DIR || defaultLocalFeedDir(home, distribution);
  return exists(join(dir, "latest-mac.yml")) ? { kind: "local-feed", dir } : null;
}

// electron-updater's generic provider speaks HTTP only, so the folder is served on loopback. Only the
// manifest and release archives are served, by exact base name: no directories, no other files.
const SERVABLE = /^(latest-mac\.yml|HeiTuz-[0-9A-Za-z.+-]+-mac-arm64\.zip(\.blockmap)?)$/;

function contentType(name) {
  return name.endsWith(".yml") ? "text/yaml" : "application/octet-stream";
}

export function startLocalFeedServer(dir) {
  const server = createServer((req, res) => {
    let name;
    try {
      name = basename(decodeURIComponent(new URL(req.url ?? "/", "http://127.0.0.1").pathname));
    } catch (error) {
      if (error instanceof URIError || (error instanceof TypeError && error.code === "ERR_INVALID_URL")) {
        res.writeHead(400).end();
        return;
      }
      throw error;
    }
    const file = join(dir, name);
    if (req.method !== "GET" || !SERVABLE.test(name) || !existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "Content-Type": contentType(name), "Content-Length": statSync(file).size, "Cache-Control": "no-store" });
    createReadStream(file).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.unref();
      const { port } = server.address();
      resolve({ url: `http://127.0.0.1:${port}/`, close: () => new Promise((done) => server.close(() => done())) });
    });
  });
}
