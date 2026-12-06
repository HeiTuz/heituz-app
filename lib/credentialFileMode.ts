import { chmodSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { logWarn } from "./logger.js";

export class CredentialFilePermissionsError extends Error {
  readonly code = "CREDENTIAL_FILE_PERMISSIONS";
  readonly status = 500;
  constructor(cause: unknown) {
    super("앱 세션 파일의 접근 권한을 제한할 수 없습니다.", { cause });
    this.name = "CredentialFilePermissionsError";
  }
}

interface PermissionIO {
  readonly stat: (path: string) => { readonly mode: number };
  readonly chmod: typeof chmodSync;
}

const permissionIO: PermissionIO = { stat: statSync, chmod: chmodSync };

/** 앱 소유 세션에만 호출하며, 내용은 읽지 않는다. */
export function secureCredentialFile(path: string, io: PermissionIO = permissionIO): void {
  if (process.platform === "win32") return;
  let file: { readonly mode: number };
  try {
    file = io.stat(path);
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return;
    throw new CredentialFilePermissionsError(cause);
  }
  try {
    const directory = io.stat(dirname(path));
    let changed = false;
    for (const [target, mode, wanted] of [
      [dirname(path), directory.mode, 0o700], [path, file.mode, 0o600],
    ] as const) {
      if ((mode & 0o077) === 0) continue;
      io.chmod(target, wanted);
      changed = true;
    }
    if (changed) logWarn("credentials", "permissions-restricted");
  } catch (cause) {
    throw new CredentialFilePermissionsError(cause);
  }
}
