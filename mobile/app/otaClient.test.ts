import assert from 'node:assert/strict';
import test from 'node:test';
import { confirmOtaBootWithFiles, readStagedOtaUpdateWithFiles, type OtaFiles } from './otaClientCore.ts';

function memoryFiles(initial: Record<string, string> = {}): { map: Map<string, string>; files: OtaFiles } {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    map,
    files: {
      readText: (name) => map.get(name) ?? null,
      writeText: (name, text) => { map.set(name, text); },
      remove: (name) => { map.delete(name); },
    },
  };
}

test('confirmOtaBootWithFiles writes boot-ok.json and clears matching staged-update.json', () => {
  const { map, files } = memoryFiles({
    'current-boot.json': JSON.stringify({ bundleId: '20261201-01', runtimeVersion: '1' }),
    'staged-update.json': JSON.stringify({ bundleId: '20261201-01', notes: 'UI update' }),
  });
  const boot = confirmOtaBootWithFiles(files, 1_700_000_000_000);
  assert.deepEqual(boot, { bundleId: '20261201-01', runtimeVersion: '1' });
  assert.deepEqual(JSON.parse(map.get('boot-ok.json') ?? '{}'), {
    bundleId: '20261201-01',
    confirmedAt: 1_700_000_000_000,
  });
  assert.equal(map.has('staged-update.json'), false);
});

test('readStagedOtaUpdateWithFiles returns pending update only when newer than current boot', () => {
  const same = memoryFiles({
    'current-boot.json': JSON.stringify({ bundleId: '20261201-01' }),
    'staged-update.json': JSON.stringify({ bundleId: '20261201-01', notes: 'already active' }),
  });
  assert.equal(readStagedOtaUpdateWithFiles(same.files), null);

  const newer = memoryFiles({
    'current-boot.json': JSON.stringify({ bundleId: '20261201-01' }),
    'staged-update.json': JSON.stringify({ bundleId: '20261201-02', notes: '새 헤더 UI' }),
  });
  assert.deepEqual(readStagedOtaUpdateWithFiles(newer.files), {
    bundleId: '20261201-02',
    notes: '새 헤더 UI',
  });
});
