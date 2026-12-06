import { downloadGrokImageUrl } from "../grokImageDownload.js";
import { logWarn } from "../logger.js";
import { FalHttpError, type FalDownload, type FalQueuePort } from "./types.js";

/**
 * What is left of the fal development transport: the result-file download KIE results use (development KIE port, cloud KIE port).
 * Nothing here sends a request to fal and no key passes through it.
 */

export interface FileDownloadDeps {
  /** Fetches a result file without credentials. The default pins the resolved address and refuses private ones. */
  readonly downloadImage?: ((url: string, signal: AbortSignal) => Promise<FalDownload>) | undefined;
  /** The hosts a result file is expected on; a file elsewhere is fetched all the same and only noted. */
  readonly fileHost: RegExp;
}

function plainHttps(url: URL): boolean {
  return url.protocol === "https:" && !url.username && !url.password && !url.port;
}

/**
 * The HTTP status a file host answered with, whichever downloader reported it. The default downloader (grokImageDownload) wraps
 * every non-2xx answer in an error whose own `status` is 502 and whose message carries the real one ("Image download failed:
 * HTTP 404"), so the message is read first; an explicit status is the fallback for a downloader that reports it directly.
 */
function upstreamStatus(error: unknown): number {
  const found = /HTTP (\d{3})/.exec(error instanceof Error ? error.message : "");
  if (found) return Number(found[1]);
  const explicit = (error as { status?: unknown } | null)?.status;
  return typeof explicit === "number" && explicit >= 100 && explicit < 600 ? explicit : 502;
}

async function defaultDownload(url: string, signal: AbortSignal): Promise<FalDownload> {
  const downloaded = await downloadGrokImageUrl(url, signal);
  return { bytes: new Uint8Array(downloaded.buffer), contentType: downloaded.mime };
}

export function fileDownload(deps: FileDownloadDeps): FalQueuePort["download"] {
  return async (url, signal) => {
    let target: URL;
    try { target = new URL(url); } catch { throw new FalHttpError(400, "download", "not a URL"); }
    if (!plainHttps(target)) throw new FalHttpError(400, "download", "file address refused");
    // Any public https host is fetched: a list of the supplier's own hosts would trap every result if it moved its CDN. The odd one is noted.
    if (!deps.fileHost.test(target.hostname)) logWarn("fal", "file_host_unexpected", { host: target.hostname });
    try {
      return await (deps.downloadImage ?? defaultDownload)(target.href, signal);
    } catch (error) {
      if (signal.aborted || error instanceof FalHttpError) throw error;
      throw new FalHttpError(upstreamStatus(error), "download", error instanceof Error ? error.message : String(error));
    }
  };
}
