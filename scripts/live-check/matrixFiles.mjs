// Result files of a finished job, read back from the person's own server (GET /generated/<name>, loopback) and kept under the
// run folder so the judge and review.html work from the same bytes. Reads only; nothing is sent upstream.
import { mkdir, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

/** File names a terminal job reports: images in `filenames`, a video in `filename` (lib/generatePipeline.ts, routes/video.ts finishMeta). */
export function resultNames(meta) {
  if (Array.isArray(meta?.filenames)) return meta.filenames.filter((name) => typeof name === 'string');
  return typeof meta?.filename === 'string' ? [meta.filename] : [];
}

// The names come from a server answer, so they are data: only plain relative paths are fetched or written.
function safeSegments(name) {
  const segments = name.split('/');
  if (segments.some((part) => part === '' || part === '.' || part === '..' || /[\\\0]/.test(part))) throw Error(`LIVE_CHECK_RESULT_NAME_INVALID: ${name}`);
  return segments;
}

/**
 * Downloads every named result and saves it as `<dir>/<rowId>-<n><ext>`.
 * @returns {Promise<{ name: string, path: string, bytes: Buffer }[]>}
 */
export async function fetchResultFiles({ fetchImpl, origin, names, dir, rowId }) {
  await mkdir(dir, { recursive: true });
  const files = [];
  for (const [index, name] of names.entries()) {
    const url = `${origin}/generated/${safeSegments(name).map(encodeURIComponent).join('/')}`;
    const response = await fetchImpl(url, { redirect: 'error' }); // a 3xx must not lead out of the loopback origin
    if (!response.ok) throw Error(`LIVE_CHECK_RESULT_FETCH_FAILED: ${response.status} ${name}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    const path = join(dir, `${rowId}-${index + 1}${extname(name)}`);
    await writeFile(path, bytes);
    files.push({ name, path, bytes });
  }
  return files;
}
