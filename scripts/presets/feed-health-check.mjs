#!/usr/bin/env node
// Checks an exported feed before it goes out (유신 2026-12-01 08:38 t1992u, step 4). Read-only; never uploads.
//
//   node scripts/presets/feed-health-check.mjs --feed <feed dir>/feed.json [--summary <export summary .json>]
//
// Exit codes:
//   0  nothing to report
//   2  usage
//   5  feed.json or the summary cannot be read
//   6  a preset in feed.json has no framing (portrait|upper|full) or no people (1|2): the upload must stop
//   7  a published run was left out for a prompt, title or model-label problem (prompt_ambiguous, title_missing,
//      title_names_person, model_label_missing, invalid_item, series_invalid). The feed is still fine to upload; sync-vm-feed.sh uploads and then
//      exits 7 so the Threads automation reports the run (preset_feed ok: false).
//      A run left out on purpose is listed in FEED_EXCLUSIONS (lib/presetFeed/exclusions.ts): the export reports it as
//      excluded_by_list, which is not counted here. That is the way to silence a run nobody will fix; remove its line to let it back in.
//      A prompts/<id>.txt file in the overrides directory does NOT rescue these runs: an override is applied only to a run that already
//      passed the export (lib/presetFeed/exportThreads.ts, applyFeedOverrides), so a run left out for prompt_ambiguous,
//      title_missing, title_names_person, model_label_missing, invalid_item or series_invalid stays out. Fix the run's own data (prompt, title,
//      model label, or a complete series receipt and matching manifest), or list it in FEED_EXCLUSIONS.
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";

export const FRAMINGS = ["portrait", "upper", "full"];
/** Exclusions that mean "published, but the feed layer could not use it": someone has to fix the prompt, title or tags. */
export const RECOVERABLE = ["prompt_ambiguous", "title_missing", "title_names_person", "model_label_missing", "invalid_item", "series_invalid"];

function stop(code, message) {
  console.error(`feed-health-check: ${message}`);
  process.exit(code);
}

let values;
try {
  ({ values } = parseArgs({ options: { feed: { type: "string" }, summary: { type: "string" } }, allowPositionals: false }));
} catch (error) {
  stop(2, error instanceof Error ? error.message : String(error));
}
if (!values.feed) stop(2, "usage: feed-health-check.mjs --feed <feed.json> [--summary <summary.json>]");

let presets;
let excluded = [];
try {
  const feed = JSON.parse(await readFile(values.feed, "utf8"));
  if (!feed || !Array.isArray(feed.presets)) throw new Error("no presets array");
  presets = feed.presets;
  if (values.summary) {
    // An empty summary (nothing printed) says nothing about exclusions; text that is not JSON is an error.
    const raw = (await readFile(values.summary, "utf8")).trim();
    const summary = raw === "" ? {} : JSON.parse(raw);
    excluded = Array.isArray(summary?.excluded) ? summary.excluded : [];
  }
} catch (error) {
  stop(5, `cannot read ${values.summary ?? values.feed}: ${error instanceof Error ? error.message : String(error)}`);
}

const untagged = presets.filter((preset) => !FRAMINGS.includes(preset?.framing) || (preset?.people !== 1 && preset?.people !== 2));
if (untagged.length > 0) {
  stop(6, `${untagged.length} preset(s) without framing/people: ${untagged.map((preset) => preset?.id).join(", ")}. Upload stopped.`);
}
const recoverable = excluded.filter((entry) => RECOVERABLE.includes(entry?.reason));
if (recoverable.length > 0) {
  const list = recoverable.map((entry) => `${entry.id} ${entry.reason}${entry.detail ? ` (${String(entry.detail).slice(0, 80)})` : ""}`);
  stop(7, `${recoverable.length} published run(s) left out of the feed, fix in the feed layer: ${list.join("; ")}`);
}
console.error(`feed-health-check: ok, ${presets.length} presets tagged, no prompt/title exclusions`);
