import { Directory, File, Paths } from 'expo-file-system';
import {
  confirmOtaBootWithFiles,
  readStagedOtaUpdateWithFiles,
  type OtaBootInfo,
  type OtaFiles,
  type OtaStagedUpdate,
} from './otaClientCore';

export type { OtaBootInfo, OtaStagedUpdate };

function otaDir() {
  return new Directory(Paths.document, 'heituz-ota');
}

const nativeOtaFiles: OtaFiles = {
  readText(name: string): string | null {
    try {
      const file = new File(otaDir(), name);
      return file.exists ? file.textSync() : null;
    } catch {
      return null;
    }
  },
  writeText(name: string, text: string): void {
    const dir = otaDir();
    dir.create({ intermediates: true, idempotent: true });
    const tmp = new File(dir, `${name}.tmp`);
    try {
      tmp.writeSync(text);
      tmp.moveSync(new File(dir, name), { overwrite: true });
    } catch {
      try { if (tmp.exists) tmp.delete(); } catch { /* ignore cleanup failures */ }
      new File(dir, name).writeSync(text);
    }
  },
  remove(name: string): void {
    try {
      const file = new File(otaDir(), name);
      if (file.exists) file.delete();
    } catch {
      // ignore cleanup failures
    }
  },
};

export function confirmOtaBoot(): OtaBootInfo | null {
  try {
    return confirmOtaBootWithFiles(nativeOtaFiles);
  } catch {
    return null;
  }
}

export function readStagedOtaUpdate(): OtaStagedUpdate | null {
  try {
    return readStagedOtaUpdateWithFiles(nativeOtaFiles);
  } catch {
    return null;
  }
}
