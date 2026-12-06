#!/usr/bin/env node
// Writes the preset feed (feed.json + thumbs/*.webp) from the runs of the Threads daily automation.
//
//   node scripts/presets/export-threads-feed.mjs --source <threads-daily root> [--out <feed dir>] [--json]
//
//   --source  the Threads daily project (the folder that holds runs/ and history/). It is only read.
//   --out     where the feed goes; default IMGGEN2_PRESET_FEED_DIR, else <IMGGEN2_CONFIG_DIR or the HeiTuz config dir>/preset-feed
//             (the folder the app reads). Never inside --source; a folder that holds something other than a feed is refused.
//   --json    print the summary as JSON instead of text.
//   --overrides-dir <dir> (or IMGGEN2_PRESET_FEED_OVERRIDES_DIR for daily sync)
//             read prompts/<run-id>.txt and thumbs/<run-id>.webp or .png for confirmed presets.
//   --seedream-mpw
//             write the prompts of Seedream runs as the MPW Seedream ModelArk paragraph (lib/presetFeed/seedreamPolish.ts).
//   IMGGEN2_PRESET_FEED_IDENTITY_LINT=exclude
//             leave out a run whose published prompt has a high face identity finding (shared/preset/identityLint.ts).
//             Unset (the default), the findings are only counted and quoted in the report.
//   --base-feed <feed dir> --prompts-dir <dir> --out <feed dir>
//             derive a new feed from a published snapshot; <run-id>.txt replaces only that prompt.
//
// Needs the server build (`npm run build:server`) because it runs the compiled lib/presetFeed modules.
import { parseArgs } from "node:util";
import { join } from "node:path";

const { values } = parseArgs({
  options: {
    source: { type: "string" }, out: { type: "string" }, json: { type: "boolean" },
    "base-feed": { type: "string" }, "prompts-dir": { type: "string" }, "overrides-dir": { type: "string" },
    "seedream-mpw": { type: "boolean" },
  },
  allowPositionals: false,
});
const baseDir = values["base-feed"];
const overridesDir = values["overrides-dir"] ?? (values["prompts-dir"] === undefined ? process.env.IMGGEN2_PRESET_FEED_OVERRIDES_DIR : undefined);
const promptsDir = overridesDir ? join(overridesDir, "prompts") : values["prompts-dir"];
const imagesDir = overridesDir ? join(overridesDir, "thumbs") : undefined;
if ((values["overrides-dir"] !== undefined && (!overridesDir || values["prompts-dir"] !== undefined)) ||
    (baseDir !== undefined ? (!baseDir || !promptsDir || !values.out || values.source !== undefined) : (!values.source || values["prompts-dir"] !== undefined))) {
  console.error("usage: export-threads-feed.mjs --source <threads-daily root> [--overrides-dir <dir>] [--seedream-mpw] [--out <feed dir>] [--json]");
  console.error("       export-threads-feed.mjs --base-feed <feed dir> (--prompts-dir <dir> | --overrides-dir <dir>) --out <feed dir> [--json]");
  process.exit(2);
}

const { defaultConfigDir } = await import("../../lib/appPaths.js");
const { exportThreadsFeed } = await import("../../lib/presetFeed/exportThreads.js");
const { formatExportReport, identityLines } = await import("../../lib/presetFeed/exportReport.js");

// The folder the app reads: IMGGEN2_PRESET_FEED_DIR, else <IMGGEN2_CONFIG_DIR or the default config dir>/preset-feed.
const outDir = values.out ?? process.env.IMGGEN2_PRESET_FEED_DIR ?? join(process.env.IMGGEN2_CONFIG_DIR ?? defaultConfigDir(), "preset-feed");
try {
  if (baseDir) {
    const { exportPromptOverrides } = await import("../../lib/presetFeed/exportPromptOverrides.js");
    const summary = await exportPromptOverrides({ baseDir, promptsDir, imagesDir, outDir });
    console.log(values.json ? JSON.stringify(summary, null, 2) : `Replaced ${summary.overridden} prompts and ${summary.covers} covers in ${summary.included.length} presets: ${outDir}\n${identityLines(summary.identity).join("\n")}`);
  } else {
    const summary = await exportThreadsFeed({ sourceDir: values.source, outDir, overrideDirs: promptsDir ? { prompts: promptsDir, images: imagesDir } : undefined, seedreamMpw: values["seedream-mpw"] === true, identityLint: process.env.IMGGEN2_PRESET_FEED_IDENTITY_LINT === "exclude" ? "exclude" : "report", metricsSnapshot: { env: process.env.IMGGEN2_PRESET_FEED_METRICS_SNAPSHOT, overridesDir } });
    console.log(values.json ? JSON.stringify(summary, null, 2) : formatExportReport(summary, outDir));
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
