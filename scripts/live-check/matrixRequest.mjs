// Request bodies of the live matrix executor: a row's JSON body plus the prompt and the fixture files it names
//. Images travel as data URLs, the way the app's own UI sends them.
import { access, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import sharp from 'sharp';
import { LIVE_PROMPT } from './liveCalls.mjs';
import { readVoices } from './matrixServer.mjs';

// The one-click "remove background" request of the canvas toolbar (ui/src/components/canvas-mode/useCanvasModeSession.ts), verbatim.
export const EDIT_BG_REMOVE_PROMPT = 'Remove the background completely. Output a PNG with a fully transparent background (real alpha channel). Keep the subject pixel-identical — do not redraw, restyle, or crop the subject.';

const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

/** Fixture names in the matrix omit the extension for tiles and prompts: `tile-01` is tile-01.png, `prompt-4000` is prompt-4000.txt. */
export function fixtureFile(name) {
  if (extname(name)) return name;
  return name.startsWith('prompt-') ? `${name}.txt` : `${name}.png`;
}

export async function assertFixtures(rows, fixturesDir) {
  const names = new Set(rows.flatMap((row) => row.fixtures ?? []).map(fixtureFile));
  for (const name of names) {
    try {
      await access(join(fixturesDir, name));
    } catch {
      throw Error(`LIVE_CHECK_FIXTURE_MISSING: ${name} (node scripts/live-check/makeFixtures.mjs)`);
    }
  }
}

async function dataUrl(fixturesDir, name, { asPng = false } = {}) {
  const bytes = await readFile(join(fixturesDir, fixtureFile(name)));
  const mime = MIME[extname(fixtureFile(name))] ?? 'application/octet-stream';
  if (asPng && mime !== 'image/png') return `data:image/png;base64,${(await sharp(bytes).png().toBuffer()).toString('base64')}`; // /api/edit takes PNG only
  return `data:${mime};base64,${bytes.toString('base64')}`;
}

async function promptOf(row, matrix, fixturesDir) {
  if (row.fixtureRole === 'prompt') return readFile(join(fixturesDir, fixtureFile(row.fixtures[0])), 'utf8');
  if (row.promptRef === 'TILE_PROMPT') return matrix.promptRefs.TILE_PROMPT;
  if (row.promptRef === 'EDIT_BG_REMOVE_PROMPT') return EDIT_BG_REMOVE_PROMPT;
  if (!row.promptSuffix) return LIVE_PROMPT;
  const { sizeNudgeSuffix } = await import('../../lib/sizeNudge.js'); // built output, like the other scripts that reach into lib/
  return `${LIVE_PROMPT}\n\n${sizeNudgeSuffix(row.promptSuffix.sizeNudgeSuffix)}`;
}

async function inputsOf(row, fixturesDir) {
  const files = row.fixtures ?? [];
  const urls = (options) => Promise.all(files.map((name) => dataUrl(fixturesDir, name, options)));
  if (row.fixtureRole === 'references') return { [row.endpoint === '/api/video/generate' ? 'referenceImages' : 'references']: await urls() };
  if (row.fixtureRole === 'sourceImage') return { sourceImage: await dataUrl(fixturesDir, files[0]) };
  if (row.fixtureRole === 'image') return { image: await dataUrl(fixturesDir, files[0], { asPng: true }) };
  if (row.fixtureRole === 'image+mask') return { image: await dataUrl(fixturesDir, files[0], { asPng: true }), mask: await dataUrl(fixturesDir, files[1]) };
  return {};
}

/** The whole POST body of a row except requestId and the supersede id, which the sender adds. */
export async function buildFields({ row, matrix, fixturesDir, fetchImpl, origin }) {
  const fields = { ...row.body, prompt: await promptOf(row, matrix, fixturesDir), ...(await inputsOf(row, fixturesDir)) };
  if (row.referenceAudios) fields.referenceAudios = await readVoices(fetchImpl, origin, row.referenceAudios.take);
  return fields;
}

/** What goes into the ledger instead of the bytes: the row's own body and the names of what was attached. */
export function bodySummary(row, fields) {
  return { ...row.body, fixtures: row.fixtures ?? [], ...(fields.referenceAudios ? { referenceAudios: fields.referenceAudios } : {}), promptChars: fields.prompt.length };
}
