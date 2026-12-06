#!/usr/bin/env node
// Uploads an exported preset feed folder (feed.json + thumbs/) to a Cloudflare R2 bucket (S3 compatible API).
//
//   node scripts/presets/publish-feed-r2.mjs --dir <feed folder> --prefix preset-feed/ [--prune] [--yes]
//
//   --dir     the folder scripts/presets/export-threads-feed.mjs wrote (required). Only read.
//   --prefix  key prefix in the bucket; default "preset-feed/" (the feed is then <bucket>/preset-feed/feed.json).
//   --prune   after the upload, remove thumbs/*.webp under the prefix that feed.json no longer names. Off by default.
//   --yes     really upload. Without it (or with --dry-run) the script only prints the plan and sends no request at all.
//
// Credentials come from the environment only, and are never printed or written: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID,
// R2_SECRET_ACCESS_KEY, R2_BUCKET. A real upload needs the network and the R2_* variables, so run it from a normal shell
// (scripts/isolated.sh empties the environment and refuses non-loopback connections on purpose). The dry run works in either.
// Needs the server build (`npm run build:server`).
import { parseArgs } from "node:util";

const USAGE = "usage: publish-feed-r2.mjs --dir <feed folder> [--prefix preset-feed/] [--prune] [--yes | --dry-run]";
const { values } = parseArgs({
  options: { dir: { type: "string" }, prefix: { type: "string" }, prune: { type: "boolean" }, yes: { type: "boolean" }, "dry-run": { type: "boolean" } },
  allowPositionals: false,
});
if (!values.dir) {
  console.error(USAGE);
  process.exit(2);
}
if (values.yes && values["dry-run"]) {
  console.error("--yes and --dry-run exclude each other.");
  process.exit(2);
}

const { publishFeed, formatPublishReport } = await import("../../lib/presetFeed/publishR2.js");
const execute = values.yes === true;
const env = process.env;
const bucketName = env.R2_BUCKET ?? "";

try {
  let target;
  if (execute) {
    const missing = ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET"].filter((name) => !env[name]);
    if (missing.length > 0) throw new Error(`Missing environment variables: ${missing.join(", ")} (their values are never printed).`);
    if (!/^[0-9a-f]{32}$/i.test(env.R2_ACCOUNT_ID)) throw new Error("R2_ACCOUNT_ID must be the 32 character hex account id.");
    if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(env.R2_BUCKET)) throw new Error("R2_BUCKET is not a valid bucket name.");
    target = { endpoint: `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`, bucket: env.R2_BUCKET, accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY };
  }
  const prune = values.prune === true;
  const report = await publishFeed({ dir: values.dir, prefix: values.prefix ?? "preset-feed/", prune, execute, target });
  console.log(formatPublishReport(report, { bucket: bucketName || "<R2_BUCKET>", prune }));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
