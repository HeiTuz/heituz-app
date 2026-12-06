// 화면 전환으로 같은 사본을 넘길 때 직전 화면의 정리가 새 화면보다 먼저 실행될 수 있다.
export function createPhotoInputOwners(remove: (path: string) => void) {
  const owners = new Map<string, number>();
  const imported = (path?: string | null): path is string =>
    !!path && /\/HeiTuzPhotoLibrary-[a-f0-9-]{36}\.[^/]+$/i.test(path);
  function discard(path: string) {
    if (imported(path) && !owners.has(path)) remove(path);
  }
  function retain(path?: string | null) {
    if (!imported(path)) return () => {};
    owners.set(path, (owners.get(path) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const remaining = (owners.get(path) ?? 1) - 1;
      if (remaining) owners.set(path, remaining);
      else {
        owners.delete(path);
        queueMicrotask(() => discard(path));
      }
    };
  }
  return { retain, discard };
}
