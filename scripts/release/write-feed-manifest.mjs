// Writes latest-mac.yml for a local electron-updater "generic" feed:
//   node scripts/release/write-feed-manifest.mjs <feed dir> <zip file name> <version>
// The shape is what electron-builder publishes (version, files[{url, sha512, size}], path, sha512, releaseDate);
// sha512 is base64 of the zip, which is what the updater checks after download.
import { createHash } from "node:crypto";
import { createReadStream, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function feedManifest({ version, zipName, sha512, size, releaseDate }) {
  return [
    `version: ${version}`,
    "files:",
    `  - url: ${zipName}`,
    `    sha512: ${sha512}`,
    `    size: ${size}`,
    `path: ${zipName}`,
    `sha512: ${sha512}`,
    `releaseDate: '${releaseDate}'`,
    "",
  ].join("\n");
}

async function sha512Base64(file) {
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("base64");
}

async function main([feed, zipName, version]) {
  if (!feed || !zipName || !version) throw new Error("usage: write-feed-manifest.mjs <feed dir> <zip name> <version>");
  const zip = join(feed, zipName);
  const manifest = feedManifest({ version, zipName, sha512: await sha512Base64(zip), size: statSync(zip).size, releaseDate: new Date().toISOString() });
  writeFileSync(join(feed, "latest-mac.yml"), manifest);
}

if (import.meta.url === `file://${process.argv[1]}`) await main(process.argv.slice(2));
