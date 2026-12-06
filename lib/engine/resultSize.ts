import { readFile, stat } from "node:fs/promises";
import { config } from "../../config.js";
import { pixelsOf } from "../historyList.js";
import type { ResultView, RunView } from "../../shared/run/index.js";
import { containedResultPath } from "./resultCommit.js";

type Pixels = { width: number; height: number };
/** What the server finds of a stored file when it answers: its pixels, and where it is on this server's disk. */
type Found = { pixels: Pixels | null; path: string | null };
type Measure = (name: string) => Promise<Found>;
type Step = RunView["steps"][number];

/** The sidecar's own record, if the app wrote one; anything unreadable counts as none. */
async function sidecarOf(full: string): Promise<{ width?: unknown; height?: unknown } | null> {
  try {
    const meta: unknown = JSON.parse(await readFile(full + ".json", "utf-8"));
    return meta && typeof meta === "object" ? meta : null;
  } catch {
    return null;
  }
}

/** What the stored file says about itself: the sidecar's numbers, else its header (read, never rewritten). Null when unknown. */
export async function measureResultFile(filename: string, generatedDir = config.storage.generatedDir): Promise<Pixels | null> {
  let full: string;
  try {
    full = containedResultPath(generatedDir, filename);
  } catch {
    return null;
  }
  const st = await stat(full).catch(() => null);
  if (!st) return null;
  const { width, height } = await pixelsOf(full, await sidecarOf(full), st, /\.mp4$/i.test(filename));
  return width && height ? { width, height } : null;
}

/** Where the stored file is on this server's disk; null when it is not there or the name leaves the folder. */
export async function locateResultFile(filename: string, generatedDir = config.storage.generatedDir): Promise<string | null> {
  let full: string;
  try {
    full = containedResultPath(generatedDir, filename);
  } catch {
    return null;
  }
  return (await stat(full).then((st) => st.isFile(), () => false)) ? full : null;
}

async function sizedResult(result: ResultView, measure: Measure): Promise<ResultView> {
  const { pixels, path } = await measure(result.filename);
  return pixels || path ? { ...result, ...pixels, ...(path ? { path } : {}) } : result;
}

async function sizedStep(step: Step, measure: Measure): Promise<Step> {
  const attempts = await Promise.all(step.attempts.map(async (attempt) => {
    if (attempt.state !== "succeeded") return attempt;
    const results = await Promise.all(attempt.results.map((result) => sizedResult(result, measure)));
    return { ...attempt, result: attempt.result ? await sizedResult(attempt.result, measure) : null, results };
  }));
  const candidate = step.reuse.applied ? step.reuse.candidate : null;
  const pixels = candidate ? (await measure(candidate.resultFilename)).pixels : null;
  const reuse = candidate && pixels ? { ...step.reuse, candidate: { ...candidate, ...pixels } } : step.reuse;
  return { ...step, attempts, reuse };
}

/**
 * The run as a reloaded client reads it: each stored result (and applied reuse candidate) carries its real pixels when measurable,
 * and each stored result the path where this server found the file, which is what a client on the same machine opens.
 */
export async function withResultSizes(view: RunView | null, generatedDir = config.storage.generatedDir): Promise<RunView | null> {
  if (!view) return view;
  const cache = new Map<string, Promise<Found>>();
  const measure: Measure = (name) => {
    if (!cache.has(name)) cache.set(name, Promise.all([measureResultFile(name, generatedDir), locateResultFile(name, generatedDir)]).then(([pixels, path]) => ({ pixels, path })));
    return cache.get(name)!;
  };
  return { ...view, steps: await Promise.all(view.steps.map((step) => sizedStep(step, measure))) };
}
