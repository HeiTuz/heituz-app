/**
 * The curated category of every preset the feed has had (docs from the feed audit of 2026-11-30, with the review fixes applied).
 * A run that is not listed here gets a category from `categoryForPreset` by its family. No node imports: the mobile app can take this file.
 */
import type { PresetFeedGroup } from "../../shared/preset/feedTypes.js";

export const CATEGORY_RUNS: Readonly<Record<PresetFeedGroup, readonly string[]>> = {
  selfie: [
    "2026-11-24-morning", "2026-11-24-lunch", "2026-11-20-morning", "2026-11-20-dinner", "2026-11-18-morning",
    "2026-11-16-morning", "2026-11-13-morning", "2026-11-07-night", "2026-11-06-night", "2026-11-04-dinner",
    "2026-10-21-dinner", "2026-10-20-dinner", "2026-10-19-lunch", "2026-10-18-dinner", "2026-10-14-dinner", "2026-10-11-dinner",
    "2026-10-07-dinner", "2026-10-06-dinner", "2026-10-05-dinner", "2026-10-04-lunch",
  ],
  beauty_profile: [
    "2026-11-29-morning", "2026-11-27-dinner", "2026-11-24-dinner", "2026-11-22-morning", "2026-11-20-lunch",
    "2026-11-14-morning", "2026-11-13-dinner", "2026-11-08-night", "2026-11-04-night", "2026-10-30-night",
    "2026-10-28-lunchclaude", "2026-10-28-lunch", "2026-10-27-gqsuit", "2026-10-26-dinner", "2026-10-23-bwwistfulfinal",
    "2026-10-22-lunch", "2026-10-18-beauty", "2026-10-08-dinner", "2026-10-07-lunch", "2026-10-05-lunch",
  ],
  daily_cafe: [
    "2026-11-30-lunch", "2026-11-28-lunch", "2026-11-26-morning", "2026-11-23-morning", "2026-11-22-lunch",
    "2026-11-19-morning", "2026-11-19-lunch", "2026-11-18-dinner", "2026-11-16-lunch", "2026-11-15-dinner", "2026-11-11-lunch",
    "2026-11-10-night", "2026-11-07-lunch", "2026-11-06-dinner", "2026-11-04-lunch", "2026-10-27-lunch", "2026-10-24-lunch",
    "2026-10-24-dinner", "2026-10-22-dinner", "2026-10-17-lunch", "2026-10-17-dinner", "2026-10-10-dinner", "2026-10-09-lunch",
    "2026-10-09-extra",
  ],
  street_daily: [
    "2026-11-27-lunch", "2026-11-22-dinner", "2026-11-17-morning", "2026-11-17-lunch", "2026-11-17-dinner", "2026-11-16-dinner",
    "2026-11-15-lunch", "2026-11-12-night", "2026-11-12-lunch", "2026-11-10-lunch", "2026-11-05-lunch", "2026-10-31-lunch",
    "2026-10-30-lunch", "2026-10-30-dinner", "2026-10-28-night", "2026-10-25-dinner", "2026-10-20-lunch", "2026-10-19-dinner",
    "2026-10-18-lunch", "2026-10-16-lunch", "2026-10-15-dinner", "2026-10-14-lunch", "2026-10-08-lunch",
  ],
  night_flash: [
    "2026-11-29-lunch", "2026-11-25-dinner", "2026-11-21-lunch", "2026-11-21-dinner", "2026-11-14-dinner", "2026-11-11-dinner",
    "2026-11-10-dinner", "2026-11-08-lunch", "2026-11-08-dinner", "2026-11-06-lunch", "2026-11-05-dinner", "2026-11-03-night",
    "2026-10-31-night", "2026-10-31-dinner", "2026-10-29-night", "2026-10-29-dinner", "2026-10-28-dinner", "2026-10-25-lunch",
    "2026-10-21-lunch", "2026-10-16-dinner", "2026-10-13-dinner", "2026-10-10-lunch", "2026-10-09-dinner", "2026-10-04-dinner",
    "2026-10-03-dinner",
  ],
  travel_outdoor: [
    "2026-11-28-dinner", "2026-11-25-lunch", "2026-11-19-dinner", "2026-11-18-lunch", "2026-11-15-morning", "2026-11-14-lunch",
    "2026-11-11-night", "2026-11-09-lunch", "2026-11-09-dinner", "2026-11-03-lunch", "2026-11-01-lunch", "2026-10-29-lunch",
    "2026-10-27-dinner", "2026-10-23-lunch", "2026-10-15-lunch", "2026-10-13-lunch", "2026-10-12-dinner", "2026-10-11-lunch",
  ],
  concept_wedding: [
    "2026-11-30-dinner", "2026-11-28-morning", "2026-11-27-morning", "2026-11-26-lunch", "2026-11-26-dinner",
    "2026-11-25-morning", "2026-11-23-lunch", "2026-11-23-dinner", "2026-11-21-morning", "2026-11-13-lunch",
    "2026-11-12-dinner", "2026-11-05-night", "2026-10-26-lunch", "2026-10-23-dinner", "2026-10-13-remarried",
    "2026-10-13-rasta", "2026-10-03-lunch", "2026-10-02-dinner",
  ],
};
