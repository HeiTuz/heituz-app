#!/usr/bin/env node
// Refuses an upload that would leave the hosted feed with fewer presets than it has now (Yusin's rule, 2026-12-01 07:27, step 4).
//
//   node scripts/presets/feed-count-guard.mjs --feed <feed dir>/feed.json [--min-count <n>] [--live-url <https feed.json>]
//
// The baseline is --min-count when given, else the number of presets in the live feed.json (GET only, never a write). The live
// address is --live-url, else IMGGEN2_PRESET_FEED_LIVE_URL, else the default hosted feed (an empty value counts as not given).
// No baseline means no upload, and a baseline of 0 is no baseline: an empty live feed or --min-count 0 would let an empty local
// feed through, so it stops too (a first publish into an empty feed goes out with --min-count 1 or more).
// Exit codes: 0 upload may go ahead; 2 usage (--min-count is not a whole number, an empty one included); 3 baseline unknown or 0
// (live GET failed, or live has 0 presets, or --min-count 0); 4 fewer presets than the baseline; 5 the local feed.json cannot be read.
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";

const DEFAULT_LIVE_URL = "https://heituz-feed.203.0.113.10.sslip.io/preset-feed/feed.json";

function stop(code, message) {
  console.error(`feed-count-guard: ${message}`);
  process.exit(code);
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return JSON.stringify(url);
  }
}

function countPresets(text, what) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${what} is not JSON`);
  }
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.presets)) throw new Error(`${what} has no presets array`);
  return parsed.presets.length;
}

let values;
try {
  ({ values } = parseArgs({ options: { feed: { type: "string" }, "min-count": { type: "string" }, "live-url": { type: "string" } }, allowPositionals: false }));
} catch (error) {
  stop(2, error instanceof Error ? error.message : String(error));
}
if (!values.feed) stop(2, "usage: feed-count-guard.mjs --feed <feed.json> [--min-count <n>] [--live-url <url>]");
const minArg = values["min-count"];
if (minArg !== undefined && !/^\d{1,6}$/.test(minArg)) stop(2, `--min-count must be a whole number, got ${JSON.stringify(minArg)}`);

let local;
try {
  local = countPresets(await readFile(values.feed, "utf8"), values.feed);
} catch (error) {
  stop(5, `cannot read the local feed: ${error instanceof Error ? error.message : String(error)}`);
}

let baseline;
let from;
if (minArg !== undefined) {
  baseline = Number(minArg);
  from = "--min-count";
} else {
  const url = [values["live-url"], process.env.IMGGEN2_PRESET_FEED_LIVE_URL].find((value) => value !== undefined && value.trim() !== "") ?? DEFAULT_LIVE_URL;
  try {
    const response = await fetch(url, { method: "GET", redirect: "error", signal: AbortSignal.timeout(20_000), headers: { "cache-control": "no-cache" } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    baseline = countPresets(await response.text(), "live feed.json");
    from = `GET ${new URL(url).host}${new URL(url).pathname}`;
  } catch (error) {
    stop(3, `live preset count unknown (${hostOf(url)}: ${error instanceof Error ? error.message : String(error)}); pass --min-count <n> to upload. Upload stopped.`);
  }
}

if (baseline === 0) stop(3, `the baseline is 0 (${from}), which protects nothing. Upload stopped; pass --min-count <n> with n of 1 or more.`);
if (local < baseline) stop(4, `local feed has ${local} presets, fewer than the live ${baseline} (${from}). Upload stopped.`);
console.error(`feed-count-guard: ok, local ${local} >= live ${baseline} (${from})`);
