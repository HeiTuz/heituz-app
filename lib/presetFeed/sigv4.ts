import { createHash, createHmac } from "node:crypto";

/**
 * AWS Signature Version 4 for one request, enough for the S3 compatible API of Cloudflare R2 (`scripts/presets/publish-feed-r2.mjs`).
 * No SDK: the repository takes no new dependency for it. `signV4` signs the headers it is given (lower-cased, trimmed) and returns the
 * `Authorization` value; the caller puts `x-amz-date` and, for S3, `x-amz-content-sha256` among them. The secret key only goes into
 * the HMAC chain and is never part of anything returned.
 */

export interface SignInput {
  readonly method: string;
  readonly url: URL;
  /** Every header to sign, including `host` and `x-amz-date`. */
  readonly headers: Readonly<Record<string, string>>;
  /** Hex SHA-256 of the body (of the empty string for no body). */
  readonly payloadHash: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly region: string;
  readonly service: string;
  /** `YYYYMMDDTHHMMSSZ`, the same value as the `x-amz-date` header. */
  readonly amzDate: string;
}

export const sha256Hex = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string): Buffer => createHmac("sha256", key).update(data).digest();

/** RFC 3986 percent-encoding, the form SigV4 asks for (`encodeURIComponent` leaves `!'()*` alone). */
const encode = (value: string): string => encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

/** `YYYYMMDDTHHMMSSZ` of a date. */
export function amzDateOf(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

function canonicalPath(url: URL): string {
  return url.pathname.split("/").map((segment) => encode(decodeURIComponent(segment))).join("/") || "/";
}

function canonicalQuery(url: URL): string {
  return [...url.searchParams.entries()].map(([key, value]) => [encode(key), encode(value)] as const)
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1))
    .map(([key, value]) => `${key}=${value}`).join("&");
}

export function signV4(input: SignInput): { readonly authorization: string; readonly signedHeaders: string; readonly signature: string } {
  const lowered = Object.entries(input.headers).map(([name, value]) => [name.toLowerCase(), value.trim().replace(/\s+/g, " ")] as const).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const signedHeaders = lowered.map(([name]) => name).join(";");
  const canonical = [
    input.method.toUpperCase(), canonicalPath(input.url), canonicalQuery(input.url),
    ...lowered.map(([name, value]) => `${name}:${value}`), "", signedHeaders, input.payloadHash,
  ].join("\n");
  const day = input.amzDate.slice(0, 8);
  const scope = `${day}/${input.region}/${input.service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", input.amzDate, scope, sha256Hex(canonical)].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${input.secretAccessKey}`, day), input.region), input.service), "aws4_request");
  const signature = createHmac("sha256", key).update(toSign).digest("hex");
  return { authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`, signedHeaders, signature };
}
