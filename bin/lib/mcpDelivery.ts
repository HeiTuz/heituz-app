import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { z } from "zod";
import type { BlobResourceContents, CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { detectImageMimeFromB64, detectVideoMimeFromB64 } from "../../lib/refs.js";
import { fetchServer, resolveServer } from "./client.js";
import { withStructuredContent } from "./mcpStructured.js";

const PER_FILE_BYTES = 8 * 1024 * 1024;
const TOTAL_BYTES = 16 * 1024 * 1024;
const MAX_FILES = 8;
const filename = z.string().min(1).max(255).regex(/^[^/\\]+$/).refine((s) => s !== "." && s !== "..");
export const resultFilesShape = {
  id: z.string().min(1),
  files: z.array(filename).min(1).max(MAX_FILES).optional().describe("Only these stored filenames from run_status"),
  maxBytes: z.number().int().min(1).max(TOTAL_BYTES).optional().describe("Total raw byte budget; default 16777216, per file maximum 8388608"),
};
const storedAnswer = z.object({ files: z.array(z.object({ filename, path: z.string().nullable().optional() })) });
type StoredFile = z.infer<typeof storedAnswer>["files"][number];

class DeliveryError extends Error {}

/** Read at most the budget plus one byte, even when a stored file changes while being read. */
async function localBytes(path: string, limit: number): Promise<Buffer> {
  const handle = await open(path, "r");
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new DeliveryError("not a regular result file");
    if (stat.size > limit) throw new DeliveryError(`byte limit exceeded (${stat.size} > ${limit})`);
    const chunks: Buffer[] = [];
    let size = 0;
    while (size <= limit) {
      const buffer = Buffer.alloc(Math.min(65536, limit + 1 - size));
      const { bytesRead } = await handle.read(buffer);
      if (!bytesRead) return Buffer.concat(chunks);
      chunks.push(buffer.subarray(0, bytesRead));
      size += bytesRead;
    }
    throw new DeliveryError(`byte limit exceeded (${limit})`);
  } finally { await handle.close(); }
}

async function serverBytes(name: string, limit: number, signal?: AbortSignal): Promise<Buffer> {
  const server = await resolveServer({});
  const response = await fetchServer(server.base, `/generated/${encodeURIComponent(name)}`, {
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000),
  });
  if (!response.ok || Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw new DeliveryError(response.ok ? `byte limit exceeded (${limit})` : `stored file HTTP ${response.status}`);
  }
  if (!response.body) throw new DeliveryError("stored file has no response body");
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) return Buffer.concat(chunks);
      size += part.value.byteLength;
      if (size > limit) throw new DeliveryError(`byte limit exceeded (${limit})`);
      chunks.push(Buffer.from(part.value));
    }
  } finally { await reader.cancel(); reader.releaseLock(); }
}

async function originalBytes(file: StoredFile, limit: number, signal?: AbortSignal) {
  if (file.path && isAbsolute(file.path)) {
    try { return await localBytes(file.path, limit); }
    catch (error) {
      if (!(error instanceof Error) || !("code" in error) || !["ENOENT", "EACCES"].includes(String(error.code))) throw error;
    }
  }
  return serverBytes(file.filename, limit, signal);
}

/** Only ledger-reported result files are eligible. No arbitrary host path or public URL input. */
export async function deliverOriginals(stdout: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<CallToolResult> {
  const args = z.object(resultFilesShape).strict().parse(input);
  const files = storedAnswer.parse(JSON.parse(stdout)).files;
  const selected = args.files ?? files.map((file) => file.filename);
  const resources: BlobResourceContents[] = [];
  const delivered: Array<{ filename: string; mimeType: string; byteSize: number }> = [];
  const omitted: Array<{ filename: string; reason: string }> = [];
  const budget = args.maxBytes ?? TOTAL_BYTES;
  let total = 0;
  for (const name of selected) {
    signal?.throwIfAborted();
    const file = files.find((entry) => entry.filename === name);
    try {
      if (!file) throw new DeliveryError("not a stored result of this run");
      if (delivered.length >= MAX_FILES) throw new DeliveryError(`file count limit (${MAX_FILES})`);
      const limit = Math.min(PER_FILE_BYTES, budget - total);
      if (limit <= 0) throw new DeliveryError(`total byte limit (${budget})`);
      const bytes = await originalBytes(file, limit, signal);
      const blob = bytes.toString("base64");
      const header = bytes.subarray(0, 32).toString("base64");
      const mimeType = detectImageMimeFromB64(header) ?? detectVideoMimeFromB64(header);
      if (!mimeType) throw new DeliveryError("unsupported original MIME; expected PNG, JPEG, WebP or video container");
      total += bytes.length;
      delivered.push({ filename: name, mimeType, byteSize: bytes.length });
      resources.push({ uri: `heituz-result://${encodeURIComponent(args.id)}/${encodeURIComponent(name)}`, mimeType, blob });
    } catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof Error)) throw error;
      omitted.push({ filename: name, reason: error.message });
    }
  }
  return withStructuredContent({ content: [{ type: "text", text: JSON.stringify({ delivered, omitted, totalBytes: total,
    limits: { perFileBytes: PER_FILE_BYTES, totalBytes: budget, maxFiles: MAX_FILES },
    note: "Original bytes, no resizing or recompression. Omitted files were not delivered; narrow files or request a larger maxBytes within the hard limit." }) },
  ...resources.map((resource) => ({ type: "resource" as const, resource }))],
  ...(omitted.length && !delivered.length ? { isError: true } : {}) });
}
