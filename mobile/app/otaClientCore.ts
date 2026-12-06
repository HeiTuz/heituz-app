export type OtaBootInfo = {
  readonly bundleId: string;
  readonly runtimeVersion?: string;
};

export type OtaStagedUpdate = {
  readonly bundleId: string;
  readonly publishedAt?: string;
  readonly notes?: string;
};

export type OtaFiles = {
  readText: (name: string) => string | null;
  writeText: (name: string, text: string) => void;
  remove: (name: string) => void;
};

function parseJsonObject(text: string | null): Record<string, unknown> | null {
  if (!text) return null;
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function confirmOtaBootWithFiles(files: OtaFiles, nowMs = Date.now()): OtaBootInfo | null {
  const current = parseJsonObject(files.readText('current-boot.json'));
  const bundleId = typeof current?.bundleId === 'string' && current.bundleId.length > 0 ? current.bundleId : null;
  if (!bundleId) return null;
  const runtimeVersion = typeof current?.runtimeVersion === 'string' ? current.runtimeVersion : undefined;
  files.writeText('boot-ok.json', JSON.stringify({ bundleId, confirmedAt: nowMs }));
  const staged = parseJsonObject(files.readText('staged-update.json'));
  if (staged?.bundleId === bundleId) {
    files.remove('staged-update.json');
  }
  return runtimeVersion ? { bundleId, runtimeVersion } : { bundleId };
}

export function readStagedOtaUpdateWithFiles(files: OtaFiles): OtaStagedUpdate | null {
  const staged = parseJsonObject(files.readText('staged-update.json'));
  const bundleId = typeof staged?.bundleId === 'string' && staged.bundleId.length > 0 ? staged.bundleId : null;
  if (!bundleId) return null;
  const current = parseJsonObject(files.readText('current-boot.json'));
  if (current?.bundleId === bundleId) return null;
  const publishedAt = typeof staged?.publishedAt === 'string' ? staged.publishedAt : undefined;
  const notes = typeof staged?.notes === 'string' && staged.notes.trim().length > 0 ? staged.notes.trim() : undefined;
  return {
    bundleId,
    ...(publishedAt ? { publishedAt } : {}),
    ...(notes ? { notes } : {}),
  };
}
