import { createHash } from "node:crypto";
import { canonicalJson } from "../../shared/run/index.js";

export const sha256Text = (text: string): string => createHash("sha256").update(text).digest("hex");

export const sha256Bytes = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** Hash of the decoded image, which is what the published file's own sha256 is. */
export const sha256Base64 = (b64: string): string => sha256Bytes(Buffer.from(b64, "base64"));

export const hashCanonical = (value: unknown): string => sha256Text(canonicalJson(value));
