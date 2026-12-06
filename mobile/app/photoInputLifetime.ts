import { useLayoutEffect } from "react";
import { iosPhotoLibrary } from "./iosPhotoLibrary";
import { createPhotoInputOwners } from "./photoInputOwners";

// 네이티브에서 앱의 tmp 경계와 소유 파일 이름을 다시 확인한다.
const files = createPhotoInputOwners((path) => iosPhotoLibrary().releaseInput(path));

export const discardPhotoInput = files.discard;
export function usePhotoInput(path: string | null | undefined) {
  useLayoutEffect(() => files.retain(path), [path]);
}

export async function whileReadingPhoto<T>(path: string, read: () => Promise<T>): Promise<T> {
  const release = files.retain(path);
  try { return await read(); }
  finally { release(); }
}
