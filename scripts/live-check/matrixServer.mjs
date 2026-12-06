// GET/PATCH helpers of the live matrix executor against the person's own server on loopback: health, capabilities,
// the setting changes of config rows and their restore. No image or video POST lives here.
import { findField } from './matrixOutcome.mjs';

const json = async (response) => {
  try { return await response.json(); } catch { return null; }
};

export async function getJson(fetchImpl, url) {
  const response = await fetchImpl(url);
  return { ok: response.ok, status: response.status, body: await json(response) };
}

/** Self-description of the server. `probe: true` marks the probe build; `probeEnv` and `probeFeatures` say what it was started with (a server side contract, 9절 6번). */
export async function readHealth(fetchImpl, origin) {
  let health;
  try {
    health = await getJson(fetchImpl, `${origin}/api/health`);
  } catch (error) {
    throw Error(`LIVE_CHECK_SERVER_UNREACHABLE: ${String(error?.cause?.code ?? error?.code ?? error?.message ?? error)}`, { cause: error });
  }
  if (!health.ok || health.body?.app !== 'imggen2') throw Error('LIVE_CHECK_NOT_IMGGEN2_SERVER');
  return health.body;
}

/** First `take` voice ids the server lists; the roster is xAI's, so it is read at run time (4.1). */
export async function readVoices(fetchImpl, origin, take) {
  const caps = await getJson(fetchImpl, `${origin}/api/capabilities`);
  const presets = findField(caps.body, 'knownPresets');
  if (!Array.isArray(presets) || presets.length < take) throw Error('LIVE_CHECK_VOICES_UNAVAILABLE');
  return presets.slice(0, take);
}

/** Row `preflight` of a guard row: the reported cap must be known and at least `official`, and the request count must exceed it. Returns a skip status or null. */
export async function runPreflight(fetchImpl, origin, preflight, requestCount = 0) {
  if (!preflight) return null;
  try {
    const caps = await getJson(fetchImpl, `${origin}${preflight.source}`);
    const actual = preflight.source === '/api/capabilities' && preflight.field === 'defaultReferenceLimit'
      ? caps.body?.limits?.maxRefCount ?? findField(caps.body, preflight.field) : findField(caps.body, preflight.field);
    const value = typeof actual === 'number' ? actual : NaN;
    if (!Number.isSafeInteger(value) || value < (preflight.official ?? Infinity)) return preflight.onFail;
    return requestCount > value ? null : preflight.onWithinCap ?? preflight.onFail;
  } catch {
    return preflight.onFail;
  }
}

async function patch(fetchImpl, origin, spec, value) {
  const response = await fetchImpl(`${origin}${spec.path}`, { method: spec.write, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [spec.field]: value }) });
  return response.ok;
}

/** Reads the setting a config row changes, so it can be written to the ledger before it is touched. null when the server will not say. */
export async function readSetting(fetchImpl, origin, spec) {
  try {
    const current = await getJson(fetchImpl, `${origin}${spec.path}`);
    const value = current.ok ? findField(current.body, spec.field) : undefined;
    return value === undefined ? null : { value };
  } catch {
    return null;
  }
}

export async function changeSetting(fetchImpl, origin, spec) {
  try { return await patch(fetchImpl, origin, spec, spec.value); } catch { return false; }
}

/** Puts a recorded `before` value back. true only when the server accepted it and reads back as the recorded value (a 200 that changed nothing is a failed restore). */
export async function restoreSetting(fetchImpl, origin, entry) {
  try {
    if (!(await patch(fetchImpl, origin, { path: entry.path, write: entry.write, field: entry.field }, entry.value))) return false;
    const now = await readSetting(fetchImpl, origin, entry);
    return now !== null && JSON.stringify(now.value) === JSON.stringify(entry.value);
  } catch {
    return false;
  }
}
