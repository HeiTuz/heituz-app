import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";

/**
 * A made-up copy of the Threads daily project for the preset feed tests: `runs/<id>/state.json`, `post/package.json`,
 * `post/publish-receipt.json`, `post/attachment.txt` and `post/image-N.jpg`, plus `history/index.jsonl`. The pictures are flat
 * colours made with sharp, so no real image is in the repository.
 */

export const STYLE_PROMPT = [
  "Create a photorealistic candid summer seaside photograph with the charm of an early-2000s film snapshot, bright direct midday sun, crisp shadows and sparkling water.",
  "A woman sits sideways on a rocky ledge with a white towel, black sunglasses and a paper bag of cherries beside her, a distant breakwater and a small boat on the horizon.",
  "Moderately wide 35mm snapshot perspective, fine visible grain, slightly cool shadows and warm highlights, no HDR and no heavy retouching.",
].join("\n\n");

export interface RunSpec {
  readonly id: string;
  readonly status?: string;
  /** Names in `concept.characters`; a prompt sentence that mentions one is taken out. */
  readonly characters?: readonly string[];
  readonly prompt?: string;
  readonly title?: string;
  readonly family?: string;
  readonly aspect?: string | null;
  readonly modelLabels?: readonly string[];
  readonly writtenAt?: string;
  readonly receipt?: "ok" | "none" | "other-run" | "unposted" | "no-attachment-match";
  readonly attachmentCharsDelta?: number;
  /** The second picture is not an image (its recorded hash is the file's own). */
  readonly corruptImage?: boolean;
  /** The second picture is not the file the package hashed. */
  readonly tamperedImage?: boolean;
  readonly noImages?: boolean;
  /** A run with a state and nothing under `post/` (not packaged yet). */
  readonly noPost?: boolean;
  readonly permalink?: string;
  readonly framing?: unknown;
  readonly people?: unknown;
  readonly conceptFraming?: unknown;
  readonly conceptPeople?: unknown;
  /** `state.concept.character` (a single name). Distinct from `characters`, the available-character pool. */
  readonly character?: string;
  /** Written as `runs/<id>/src.json` `{ identity_spec }`. */
  readonly identitySpec?: unknown;
}

const sha = (bytes: Buffer | string): string => createHash("sha256").update(bytes).digest("hex");

export async function pictureBytes(seed: number, width = 800, height = 1000): Promise<Buffer> {
  const channel = (offset: number) => (seed * 53 + offset * 97) % 256;
  return sharp({ create: { width, height, channels: 3, background: { r: channel(1), g: channel(2), b: channel(3) } } }).jpeg().toBuffer();
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 1)}\n`);
}

export async function writeRun(root: string, spec: RunSpec): Promise<void> {
  const dir = join(root, "runs", spec.id);
  const post = join(dir, "post");
  const prompt = spec.prompt ?? STYLE_PROMPT;
  const files: { file: string; sha256: string; model_label: string }[] = [];
  if (!spec.noImages && !spec.noPost) {
    for (let index = 1; index <= 4; index++) {
      const bytes = spec.corruptImage && index === 2 ? Buffer.from("not an image at all") : await pictureBytes(parseInt(sha(spec.id).slice(0, 6), 16) + index * 7919);
      await mkdir(post, { recursive: true });
      await writeFile(join(post, `image-${index}.jpg`), spec.tamperedImage && index === 2 ? Buffer.concat([bytes, Buffer.from("x")]) : bytes);
      files.push({ file: `image-${index}.jpg`, sha256: sha(bytes), model_label: (spec.modelLabels ?? ["Test Model 1"])[0]! });
    }
  }
  const date = spec.id.slice(0, 10);
  await writeJson(join(dir, "state.json"), {
    run: spec.id, date, slot: spec.id.slice(11), status: spec.status ?? "post_ready",
    concept: {
      title: "english title", family: spec.family ?? "coastal vacation portrait",
      aspect: spec.aspect === undefined ? "3:4" : spec.aspect, characters: spec.characters ?? [],
      ...(spec.character !== undefined ? { character: spec.character } : {}),
      ...(spec.conceptFraming !== undefined ? { framing: spec.conceptFraming } : {}),
      ...(spec.conceptPeople !== undefined ? { people: spec.conceptPeople } : {}),
    },
    assigned_params: {},
  });
  if (spec.noPost) return;
  await writeJson(join(post, "package.json"), {
    run: spec.id, concept_title: spec.title ?? `제목 ${spec.id}`, family: spec.family ?? "coastal vacation portrait", images: files,
    ...(spec.framing !== undefined ? { framing: spec.framing } : {}),
    ...(spec.people !== undefined ? { people: spec.people } : {}),
  });
  await writeFile(join(post, "attachment.txt"), `${prompt}\n`);
  if (spec.identitySpec !== undefined) {
    await writeJson(join(dir, "src.json"), { identity_spec: spec.identitySpec });
  }
  if (spec.receipt === "none") return;
  const live = [...prompt.trim()].length + (spec.attachmentCharsDelta ?? 0);
  await writeJson(join(post, "publish-receipt.json"), {
    run: spec.receipt === "other-run" ? "2020-01-01-lunch" : spec.id, publisher: "threads-api", mode: "attachment",
    body: { status: spec.receipt === "unposted" ? "failed" : "posted", remote_id: "1" }, replies: [{ status: "posted", remote_id: "2" }],
    verify: { body_permalink: spec.permalink ?? `https://www.threads.com/@someone/post/${spec.id}`, attachment_matches: spec.receipt !== "no-attachment-match", attachment_live_chars: live },
    written_at: spec.writtenAt ?? `${date}T03:00:00+00:00`,
  });
}

export async function writeHistory(root: string, rows: readonly { run: string; outcome: string }[]): Promise<void> {
  await mkdir(join(root, "history"), { recursive: true });
  await writeFile(join(root, "history", "index.jsonl"), rows.map((row) => JSON.stringify({ kind: "outcome", date: row.run.slice(0, 10), ...row, at: "2026-10-01T00:00:00+00:00" })).join("\n") + "\n");
}

/** Every file under `root` with its size, mtime and content digest: the same listing before and after means nothing was written. */
export async function snapshotTree(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { out.push(`${path}/`); await walk(path); continue; }
      const info = await stat(path);
      out.push(`${path} ${info.size} ${info.mtimeMs} ${sha(await readFile(path))}`);
    }
  };
  await walk(root);
  return out;
}
