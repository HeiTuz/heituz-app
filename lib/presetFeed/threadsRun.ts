import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { mentionsName, toStylePrompt, type StyleRemoval } from "../../shared/preset/stylePrompt.js";
import { PRESET_FEED_MAX_IMAGES, type PresetFeedMetrics, type PresetFraming } from "../../shared/preset/feedTypes.js";
import { FEED_TITLE_OVERRIDES } from "./exclusions.js";
import { runMetadata } from "./feedMetadata.js";
import { growthTagFraming, type GrowthTags } from "./growthTags.js";
import { peopleFromCast, readRunIdentitySpec } from "./peopleFromCast.js";

/**
 * Reads one run of the Threads daily automation (`runs/<id>/`) and decides whether it becomes a preset. Only a run whose
 * publication is confirmed counts: the receipt names this run, the post and its prompt reply are `posted`, the prompt on the
 * reply is the text that is in `attachment.txt`, and the images are the files the package hashed. Held, revoked, unpublished or
 * doubtful runs are left out with a reason; nothing here writes.
 */

export type ExclusionReason =
  | "held" | "revoked" | "not_post_ready" | "unreadable_run" | "no_post_package" | "no_publish_receipt"
  | "receipt_run_mismatch" | "publish_not_confirmed" | "prompt_not_public" | "attachment_mismatch"
  | "image_missing" | "image_hash_mismatch" | "prompt_ambiguous" | "title_missing" | "title_names_person" | "model_label_missing" | "series_invalid";

export interface RunImage {
  readonly file: string;
  readonly sha256: string;
  readonly bytes: Buffer;
}

export interface RunCandidate {
  readonly id: string;
  readonly title: string;
  readonly family: string;
  readonly date: string;
  readonly slot: string;
  readonly publishedAt: string;
  readonly images: readonly RunImage[];
  readonly prompt: string;
  readonly removed: readonly StyleRemoval[];
  readonly aspect: string | null;
  readonly modelLabel: string;
  readonly permalink: string | undefined;
  readonly framing?: PresetFraming | null | undefined;
  readonly people?: number | null | undefined;
  readonly metrics?: PresetFeedMetrics | null | undefined;
}

export type RunRead =
  | { readonly ok: true; readonly candidate: RunCandidate }
  | { readonly ok: false; readonly reason: ExclusionReason; readonly detail?: string };

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const fail = (reason: ExclusionReason, detail?: string): RunRead => (detail === undefined ? { ok: false, reason } : { ok: false, reason, detail });

/** `undefined` when the file is not there; a file that cannot be parsed throws (the caller reports it as unreadable). */
async function readOptional(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function readJson(path: string): Promise<Json | undefined> {
  const raw = await readOptional(path);
  if (raw === undefined) return undefined;
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) throw new Error(`${path} is not an object`);
  return parsed;
}

/** The people a run names itself: its characters and the character batches of its lanes. */
export function namesOfRun(state: Json): string[] {
  const concept = isRecord(state.concept) ? state.concept : {};
  const names = [text(concept.character), ...list(concept.characters).map(text)];
  for (const lane of Object.values(isRecord(state.assigned_params) ? state.assigned_params : {})) {
    if (!isRecord(lane)) continue;
    names.push(text(lane.character), ...list(lane.character_batch).map((entry) => (isRecord(entry) ? text(entry.character) : "")));
  }
  const unique = new Set(names.filter((name) => name !== ""));
  for (const name of [...unique]) unique.add(name.replace(/\s+/g, ""));
  return [...unique];
}

/** The model label without the person it was run for ("... · 내 Soul 캐릭터 Aoi"): a segment that names a character or a known person goes. */
export function publicModelLabel(labels: readonly string[], names: readonly string[]): string {
  const segments = labels.flatMap((label) => label.split(" · ")).map((segment) => segment.trim())
    .filter((segment) => segment !== "" && !/캐릭터|character|soul\s*id/i.test(segment)
      && !mentionsName(segment, names));
  return [...new Set(segments)].join(" / ").slice(0, 80);
}

function confirmedBy(receipt: Json, id: string): ExclusionReason | null {
  if (text(receipt.run) !== id) return "receipt_run_mismatch";
  const body = isRecord(receipt.body) ? receipt.body : {};
  const replies = list(receipt.replies).filter(isRecord);
  const verify = isRecord(receipt.verify) ? receipt.verify : {};
  const posted = text(body.status) === "posted" && replies.length > 0 && replies.every((reply) => text(reply.status) === "posted");
  if (!posted || Number.isNaN(Date.parse(text(receipt.written_at)))) return "publish_not_confirmed";
  if (text(receipt.mode) !== "attachment" || verify.attachment_matches !== true) return "prompt_not_public";
  return null;
}

function permalinkOf(receipt: Json): string | undefined {
  const verify = isRecord(receipt.verify) ? receipt.verify : {};
  const value = text(verify.body_permalink);
  try {
    const url = new URL(value);
    return url.protocol === "https:" && /(^|\.)threads\.(?:com|net)$/.test(url.hostname) ? value : undefined;
  } catch {
    return undefined;
  }
}

async function readImages(postDir: string, pkg: Json): Promise<RunImage[] | { reason: ExclusionReason; detail: string }> {
  const images: RunImage[] = [];
  for (const entry of list(pkg.images).filter(isRecord).slice(0, PRESET_FEED_MAX_IMAGES)) {
    const file = text(entry.file);
    if (!/^[A-Za-z0-9._-]+$/.test(file)) return { reason: "image_missing", detail: file };
    const bytes = await readFile(join(postDir, file)).catch(() => undefined);
    if (!bytes) return { reason: "image_missing", detail: file };
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (sha256 !== text(entry.sha256)) return { reason: "image_hash_mismatch", detail: file };
    images.push({ file, sha256, bytes });
  }
  return images.length === 0 ? { reason: "image_missing", detail: "no images" } : images;
}

function aspectOf(concept: Json): string | null {
  const value = text(concept.aspect);
  return /^\d{1,2}:\d{1,2}$/.test(value) ? value : null;
}

/** The first value that is there. An explicit `null` is "no value": it never hides a later source or the id table (it only stays `null` when nothing else has one). */
function tagField(sources: readonly Json[], key: string): unknown {
  let sawNull = false;
  for (const source of sources) {
    const value = source[key];
    if (value === null) sawNull = true;
    else if (value !== undefined) return value;
  }
  return sawNull ? null : undefined;
}

/** The run's own value, else the id table's; `null` only when one of them says null and neither has a value. */
function ownOrTable<T>(own: T | null | undefined, table: T | null | undefined): T | null | undefined {
  return own ?? table ?? (own === null || table === null ? null : undefined);
}

function framingTag(sources: readonly Json[]): PresetFraming | null | undefined {
  const raw = tagField(sources, "framing");
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  return (typeof raw === "string" ? raw.trim() : raw) as PresetFraming;
}

function peopleTag(sources: readonly Json[]): number | null | undefined {
  const raw = tagField(sources, "people");
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  return raw as number;
}

function statusReason(state: Json, outcome: string | undefined): RunRead | null {
  if (outcome === "revoked") return fail("revoked");
  if (text(state.status) === "held" || outcome === "held") return fail("held");
  return text(state.status) === "post_ready" ? null : fail("not_post_ready", text(state.status) || "no status");
}

/** The prompt text as it stands on the reply: the live character count Threads read back must match it. */
function publicAttachment(raw: string | undefined, receipt: Json): string | RunRead {
  if (raw === undefined) return fail("prompt_not_public", "attachment.txt");
  const prompt = raw.trim();
  const verify = isRecord(receipt.verify) ? receipt.verify : {};
  const live = verify.attachment_live_chars;
  // No count read back from Threads means nothing ties this file to what was published.
  if (typeof live !== "number") return fail("prompt_not_public", "no attachment_live_chars in the receipt");
  if ([...prompt].length !== live) return fail("attachment_mismatch", `${[...prompt].length} != ${live}`);
  return prompt;
}

/** Decides one run. `outcome` is the last outcome the automation's history recorded for it, when it has one. */
export async function readThreadsRun(runsDir: string, id: string, outcome: string | undefined, tags?: GrowthTags): Promise<RunRead> {
  const dir = join(runsDir, id);
  try {
    const state = await readJson(join(dir, "state.json"));
    if (!state) return fail("unreadable_run", "state.json");
    const blocked = statusReason(state, outcome);
    if (blocked) return blocked;
    const pkg = await readJson(join(dir, "post", "package.json"));
    if (!pkg) return fail("no_post_package");
    const receipt = await readJson(join(dir, "post", "publish-receipt.json"));
    if (!receipt) return fail("no_publish_receipt");
    const unconfirmed = confirmedBy(receipt, id);
    if (unconfirmed) return fail(unconfirmed);
    return await assemble(dir, id, state, pkg, receipt, tags);
  } catch (error) {
    return fail("unreadable_run", error instanceof Error ? error.message : String(error));
  }
}

function nonNegInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

/** Reads `post/insights.jsonl` (written by `threads_publish.py insights`) for the highest Threads view count of `mediaId`. */
export async function readInsightsMetrics(postDir: string, mediaId?: string): Promise<PresetFeedMetrics | undefined> {
  const raw = await readOptional(join(postDir, "insights.jsonl"));
  if (raw === undefined) return undefined;
  const entries: { mediaId: string; views: number }[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!isRecord(parsed)) continue;
    const m = isRecord(parsed.metrics) ? parsed.metrics : parsed;
    const views = nonNegInt(m.views ?? m.threadsViews ?? m.threads_views ?? m.view_count);
    if (views !== undefined) entries.push({ mediaId: text(parsed.media_id), views });
  }
  if (entries.length === 0) return undefined;
  const target = text(mediaId);
  const matched = target ? entries.filter((entry) => entry.mediaId === target) : [];
  const pool = matched.length > 0 ? matched : entries;
  return { threadsViews: Math.max(...pool.map((entry) => entry.views)) };
}

function readCandidateMetrics(sources: readonly Json[]): PresetFeedMetrics | undefined {
  let threadsViews: number | undefined;
  let likes: number | undefined;
  let generations: number | undefined;
  for (const src of sources) {
    const m = isRecord(src.metrics) ? src.metrics : src;
    threadsViews ??= nonNegInt(m.threadsViews ?? m.threads_views ?? m.views ?? m.view_count);
    likes ??= nonNegInt(m.likes ?? m.like_count);
    generations ??= nonNegInt(m.generations ?? m.generation_count);
  }
  if (threadsViews === undefined && likes === undefined && generations === undefined) return undefined;
  return {
    ...(threadsViews !== undefined ? { threadsViews } : {}),
    ...(likes !== undefined ? { likes } : {}),
    ...(generations !== undefined ? { generations } : {}),
  };
}

async function assemble(dir: string, id: string, state: Json, pkg: Json, receipt: Json, tags: GrowthTags | undefined): Promise<RunRead> {
  const concept = isRecord(state.concept) ? state.concept : {};
  const prompt = publicAttachment(await readOptional(join(dir, "post", "attachment.txt")), receipt);
  if (typeof prompt !== "string") return prompt;
  const images = await readImages(join(dir, "post"), pkg);
  if (!Array.isArray(images)) return fail(images.reason, images.detail);
  const meta = runMetadata(id);
  const title = meta.title ?? FEED_TITLE_OVERRIDES[id] ?? (text(pkg.concept_title) || text(concept.title_ko));
  if (title === "") return fail("title_missing");
  const names = namesOfRun(state);
  // A title is public text too: a run's own people are not named in it either. (A person the run does not list cannot be found by rule.)
  if (mentionsName(title, names)) return fail("title_names_person");
  const style = toStylePrompt(prompt, names);
  if (style.ambiguous) return fail("prompt_ambiguous", style.ambiguous);
  const labels = list(pkg.images).filter(isRecord).slice(0, PRESET_FEED_MAX_IMAGES).map((entry) => text(entry.model_label));
  const modelLabel = publicModelLabel(labels, names);
  if (modelLabel === "") return fail("model_label_missing");
  const sources = [pkg, concept, state];
  const ownFraming = framingTag(sources);
  const knownFraming = ownOrTable(ownFraming, meta.framing);
  // Last resort, only when the run, its state and the id table all leave the framing empty: the automation's own `framing` tag.
  const framing = knownFraming ?? growthTagFraming(tags, id) ?? knownFraming;
  const ownPeople = peopleTag(sources);
  const knownPeople = ownOrTable(ownPeople, meta.people);
  // Last resort, only when the run, its state and the id table all leave people empty:
  // concept.character (one named person → 1) or identity_spec.people (length 1 or 2).
  const people = knownPeople === undefined || knownPeople === null
    ? peopleFromCast(concept, await readRunIdentitySpec(dir, pkg, concept, state)) ?? knownPeople
    : knownPeople;
  const bodyMediaId = isRecord(receipt.body) ? text(receipt.body.remote_id) : "";
  const insights = await readInsightsMetrics(join(dir, "post"), bodyMediaId);
  const metrics = readCandidateMetrics([...(insights ? [{ threadsViews: insights.threadsViews }] : []), receipt, pkg, state]);
  return { ok: true, candidate: {
    id, title, family: text(pkg.family) || text(concept.family) || "other", date: text(pkg.date) || text(state.date),
    slot: text(pkg.slot) || text(state.slot), publishedAt: new Date(text(receipt.written_at)).toISOString(), images,
    prompt: style.prompt, removed: style.removed, aspect: aspectOf(concept), modelLabel, permalink: permalinkOf(receipt),
    ...(framing !== undefined ? { framing } : {}),
    ...(people !== undefined ? { people } : {}),
    ...(metrics !== undefined ? { metrics } : {}),
  } };
}
