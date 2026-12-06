import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { placeResultFile } from "./resultFiles.js";

const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

export async function fileToDataUri(path: string): Promise<string> {
  const b64 = (await readFile(path)).toString("base64");
  const ext = extname(path).slice(1).toLowerCase();
  const mime = MIME[ext] || "image/png";
  return `data:${mime};base64,${b64}`;
}

export async function dataUriToFile(dataUri: string, outPath: string): Promise<string> {
  const m = dataUri.match(/^data:([^;]+);base64,(.+)$/);
  const raw = (m ? m[2] : dataUri) ?? "";
  await placeResultFile(outPath, Buffer.from(raw, "base64"), outPath);
  return outPath;
}

export function defaultOutName(index: number, total: number, ext = "png"): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  if (total <= 1) return `heituz-${stamp}.${ext}`;
  return `heituz-${stamp}-${index}.${ext}`;
}

export async function readStdin() {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf-8").trim();
}
