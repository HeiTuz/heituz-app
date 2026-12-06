import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { mentionsName, toStylePrompt } from "../../shared/preset/stylePrompt.js";
import type { PresetFraming } from "../../shared/preset/feedTypes.js";
import { publicModelLabel, readInsightsMetrics, type RunCandidate, type RunImage, type RunRead } from "./threadsRun.js";

/**
 * A Threads series run (`threads_series_publish.py`): one carousel post plus N prompt replies, each reply one card. The run
 * stays `held` in its `state.json` after posting, so the daily export skips it; this reads the series' own files instead and
 * makes one preset per card. Only a series whose `post/series-receipt.json` says `complete: true` counts, and then the receipt,
 * the ledger, the manifest (`<threads-daily>/series/<series_id>.json`), the prompt files and the pictures must agree: the ledger
 * names the manifest's hash, every post is `posted`, each prompt file is the text the ledger hashed, each picture is the file the
 * manifest hashed. A receipt that is missing, unreadable or not complete is "no series" (the run goes the normal way). A
 * complete one that does not hold together leaves the whole run out as `series_invalid`. Nothing here writes.
 */

/** The kind of picture, as the automation names it; the series plan (section 7) uses one shared family for the studio cards. */
export const SERIES_FAMILY = "profile-photo close-up";

export type SeriesRead =
  | { readonly kind: "none" }
  | { readonly kind: "complete"; readonly reads: readonly { readonly id: string; readonly read: RunRead }[] };

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const sha256 = (bytes: Buffer | string): string => createHash("sha256").update(bytes).digest("hex");

class Invalid extends Error {}
const must = (ok: boolean, message: string): void => { if (!ok) throw new Invalid(message); };

async function readOptionalBytes(path: string): Promise<Buffer | undefined> {
  try {
    return await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function parseObject(raw: Buffer, name: string): Json {
  const parsed: unknown = JSON.parse(raw.toString("utf8"));
  must(isRecord(parsed), `${name} is not an object`);
  return parsed as Json;
}

function threadsPermalink(value: unknown): string | undefined {
  try {
    const url = new URL(text(value));
    return url.protocol === "https:" && /(^|\.)threads\.(?:com|net)$/.test(url.hostname) ? text(value) : undefined;
  } catch {
    return undefined;
  }
}

/** `W:H` in lowest terms, when both are positive whole numbers. */
function aspectOf(width: unknown, height: unknown): string | null {
  if (typeof width !== "number" || typeof height !== "number" || !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) return null;
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const divisor = gcd(width, height);
  const aspect = `${width / divisor}:${height / divisor}`;
  return /^\d{1,2}:\d{1,2}$/.test(aspect) ? aspect : null;
}

/** The names of the people the cards show ("Eunho 은호" → the whole string and each word), so none of them is in a title or prompt. */
function hasPostedRow(receipt: Json): boolean {
  const body = isRecord(receipt.body) ? receipt.body : {};
  if (text(body.status) === "posted") return true;
  return list(receipt.replies).some((row) => isRecord(row) && text(row.status) === "posted");
}

/** Manifest `model` may be the engine size string (`Seedream 5.5 fal:3:4:1.5K`); the live feed writes `Seedream 5.5 (KIE)`. */
function seriesModelLabel(raw: string, names: readonly string[]): string {
  const label = publicModelLabel([raw], names);
  return /^Seedream 5\.5\s+fal:\S+$/i.test(label) ? "Seedream 5.5 (KIE)" : label;
}

function namesOf(replies: readonly Json[]): string[] {
  const names = new Set<string>();
  for (const reply of replies) {
    const character = text(reply.character);
    if (character === "") continue;
    names.add(character);
    for (const word of character.split(/\s+/)) names.add(word);
  }
  return [...names];
}

function posted(row: unknown, what: string): Json {
  must(isRecord(row) && text(row.status) === "posted" && text(row.remote_id) !== "", `${what} is not posted`);
  return row as Json;
}

/**
 * Reads the series of run `id`, when it has a complete receipt. `seriesDir` is the folder of the manifests. The run's held or
 * revoked state is not looked at here: a series run stays held after posting, and the caller leaves a revoked one out.
 */
export async function readSeriesRun(runsDir: string, id: string, seriesDir: string): Promise<SeriesRead> {
  const postDir = join(runsDir, id, "post");
  const rawReceipt = await readOptionalBytes(join(postDir, "series-receipt.json")).catch(() => undefined);
  if (rawReceipt === undefined) return { kind: "none" };
  let receipt: Json;
  try {
    receipt = parseObject(rawReceipt, "series-receipt.json");
  } catch {
    return { kind: "none" };
  }
  // Posts already made but the receipt is not complete must not fall through to a quiet "held":
  // health-check treats series_invalid as exit 7. No receipt, or a file that will not parse, stays "none".
  if (receipt.complete !== true) {
    if (hasPostedRow(receipt)) {
      return { kind: "complete", reads: [{ id, read: { ok: false, reason: "series_invalid", detail: "receipt is not complete though posts were made" } }] };
    }
    return { kind: "none" };
  }
  const invalid = (detail: string): SeriesRead => ({ kind: "complete", reads: [{ id, read: { ok: false, reason: "series_invalid", detail } }] });
  try {
    return await assembleSeries(postDir, id, receipt, seriesDir);
  } catch (error) {
    return invalid(error instanceof Error ? error.message : String(error));
  }
}

async function assembleSeries(postDir: string, id: string, receipt: Json, seriesDir: string): Promise<SeriesRead> {
  must(text(receipt.run) === id, `receipt is for run ${text(receipt.run) || "?"}`);
  const seriesId = text(receipt.series_id);
  must(/^[A-Za-z0-9._-]{1,64}$/.test(seriesId), "bad series_id");
  const written = Date.parse(text(receipt.written_at));
  must(!Number.isNaN(written), "receipt has no written_at");

  const rawManifest = await readOptionalBytes(join(seriesDir, `${seriesId}.json`));
  must(rawManifest !== undefined, `manifest series/${seriesId}.json is missing`);
  const manifest = parseObject(rawManifest!, "manifest");
  must(text(manifest.run) === id && text(manifest.series_id) === seriesId, "manifest is for another run");
  const rawLedger = await readOptionalBytes(join(postDir, "series-ledger.json"));
  must(rawLedger !== undefined, "series-ledger.json is missing");
  const ledger = parseObject(rawLedger!, "ledger");
  must(text(ledger.series_id) === seriesId && text(ledger.run) === id, "ledger is for another series");
  must(text(ledger.manifest_sha256) === sha256(rawManifest!), "the manifest is not the file the ledger posted from");

  const replies = list(manifest.replies).filter(isRecord);
  const images = list(manifest.images).filter(isRecord);
  must(replies.length >= 1 && replies.length <= 99 && replies.length === list(manifest.replies).length, "manifest has no usable replies");
  must(list(ledger.replies).length === replies.length && list(receipt.replies).length === replies.length, "reply counts differ between manifest, ledger and receipt");
  const verify = isRecord(receipt.verify) ? receipt.verify : {};
  const verifyBody = isRecord(verify.body) ? verify.body : {};
  const verifyReplies = list(verify.replies);
  must(verifyReplies.length === replies.length, "verify has another reply count");

  const body = posted(ledger.body, "the body post");
  const metrics = await readInsightsMetrics(postDir, text(body.remote_id));
  const publishedAt = Date.parse(text(body.at));
  must(!Number.isNaN(publishedAt), "ledger body has no time (at)");
  must(isRecord(receipt.body) && text(receipt.body.remote_id) === text(body.remote_id), "receipt and ledger name different body posts");
  must(verifyBody.text_matches === true, "the live body text was not confirmed");
  const permalink = threadsPermalink(verifyBody.permalink);
  const date = /^(\d{4}-\d{2}-\d{2})-([A-Za-z0-9._-]{1,32})$/.exec(id);
  must(date !== null, "run id is not <date>-<slot>");
  const names = namesOf(replies);
  const label = seriesModelLabel(text(manifest.model), names);

  const orders = new Set<number>();
  const reads: { id: string; read: RunRead }[] = [];
  for (const [index, reply] of replies.entries()) {
    const order = reply.order;
    must(typeof order === "number" && Number.isInteger(order) && order >= 1 && order <= 99 && !orders.has(order), `reply ${index + 1} has a bad order`);
    const cardOrder = order as number;
    orders.add(cardOrder);
    must(cardOrder === index + 1, "replies are not in order 1..N");
    const row = posted(list(ledger.replies)[index], `reply ${order}`);
    const mirrored = list(receipt.replies)[index];
    must(isRecord(mirrored) && text(mirrored.remote_id) === text(row.remote_id), `receipt and ledger name different posts for reply ${order}`);
    must(text(row.reply_to) !== "", `reply ${order} has no reply_to`);
    const live = verifyReplies[index];
    must(isRecord(live) && live.text_matches === true && live.attachment_matches === true && live.parent_verified !== false && text(live.id) === text(row.remote_id), `reply ${order} was not confirmed live`);

    const picture = images.find((entry) => entry.order === reply.image_order);
    must(picture !== undefined, `reply ${order} names no picture`);
    const pictureFile = text(picture!.path);
    const pictureBytes = pictureFile === "" ? undefined : await readOptionalBytes(pictureFile);
    must(pictureBytes !== undefined, `picture of reply ${order} is missing`);
    must(sha256(pictureBytes!) === text(picture!.sha256), `picture of reply ${order} is not the file the manifest hashed`);
    const promptFile = text(reply.prompt_file);
    const promptBytes = promptFile === "" ? undefined : await readOptionalBytes(promptFile);
    must(promptBytes !== undefined, `prompt of reply ${order} is missing`);
    const promptHash = sha256(promptBytes!);
    must(promptHash === text(reply.prompt_sha256) && promptHash === text(row.attachment_sha256), `prompt of reply ${order} is not the text that was posted`);

    const itemId = `${id}-${order}`;
    const title = text(reply.title);
    if (title === "") { reads.push({ id: itemId, read: { ok: false, reason: "title_missing" } }); continue; }
    if (mentionsName(title, names)) { reads.push({ id: itemId, read: { ok: false, reason: "title_names_person" } }); continue; }
    const style = toStylePrompt(promptBytes!.toString("utf8").trim(), names);
    if (style.ambiguous) { reads.push({ id: itemId, read: { ok: false, reason: "prompt_ambiguous", detail: style.ambiguous } }); continue; }
    if (label === "") { reads.push({ id: itemId, read: { ok: false, reason: "model_label_missing" } }); continue; }
    const image: RunImage = { file: `series-${order}`, sha256: text(picture!.sha256), bytes: pictureBytes! };
    // Newest first in the feed: card 1 keeps body.at, each later card is one second earlier, so the six appear as 1..N.
    const cardPublishedAt = new Date(publishedAt - (cardOrder - 1) * 1000).toISOString();
    const cardPermalink = threadsPermalink(isRecord(live) ? live.permalink : undefined) ?? permalink;
    const candidate: RunCandidate = {
      id: itemId, title, family: SERIES_FAMILY, date: date![1]!, slot: date![2]!, publishedAt: cardPublishedAt,
      images: [image], prompt: style.prompt, removed: style.removed, aspect: aspectOf(picture!.width, picture!.height), modelLabel: label,
      permalink: cardPermalink,
      // The manifest's own values; null stays null, so the health check of sync-vm-feed.sh stops an untagged card.
      framing: (reply.framing === null ? null : typeof reply.framing === "string" ? reply.framing.trim() : undefined) as PresetFraming | null | undefined,
      people: (reply.people === null ? null : typeof reply.people === "number" ? reply.people : undefined),
      ...(metrics !== undefined ? { metrics } : {}),
    };
    reads.push({ id: itemId, read: { ok: true, candidate } });
  }
  return { kind: "complete", reads };
}
