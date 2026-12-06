/**
 * 룩 이미지의 수명 관리. 룩 이미지는 64×4096 RGBA8(1MB)이라 한 번에 하나만 쥐고, 다른 룩을 부르면 앞의 것을 놓는다.
 * 푼 표 바이트(lookCatalog의 최근 3개 LRU, 약 3MB)는 이 캐시 밖에 있다. release()가 port.clear로 같이 비운다.
 * 순수 모듈이다(Skia를 import하지 않는다): 표를 읽고(load) 이미지로 만들고(make) 놓는(dispose) 일은 호출자가 꽂는다.
 *
 * use()는 이미지를 쓰는 콜백을 동기로만 받는다. 표를 읽는 await는 콜백 전에 끝나고, 보관 이미지를 확인하는 곳부터
 * 콜백이 끝나는 곳까지는 yield가 없다. 그래서 다른 렌더가 룩을 바꿔 이미지를 dispose해도 쓰는 도중에 죽지 않는다.
 * release()는 편집기를 닫을 때 부른다. 닫힌 뒤 늦게 도착한 호출은 이미지를 보관하지 않고 쓴 즉시 놓는다.
 */
import type { LookId } from "../modules/render/color/lookCatalog";

export type LookCachePort<T> = {
  load(id: LookId): Promise<Uint8Array>;
  make(table: Uint8Array): T | null;
  dispose(image: T): void;
  /** release() 때 같이 비울 바깥 캐시(푼 표 LRU 등). */
  clear?(): void;
};

export type LookCache<T> = {
  use<R>(id: LookId, run: (image: T) => R): Promise<R>;
  release(): void;
  /** 지금 보관 중인 룩. 시험과 진단용이다. */
  held(): LookId | null;
};

export function createLookCache<T>(port: LookCachePort<T>): LookCache<T> {
  let kept: { id: LookId; image: T } | null = null;
  let epoch = 0;
  return {
    async use(id, run) {
      if (kept?.id !== id) {
        const seen = epoch;
        const table = await port.load(id);
        if (kept?.id !== id) {
          const image = port.make(table);
          if (!image) throw new Error("룩 이미지를 만들지 못했어요");
          if (seen !== epoch) {
            try { return run(image); } finally { port.dispose(image); }
          }
          if (kept) port.dispose(kept.image);
          kept = { id, image };
        }
      }
      // 위 분기를 지나면 kept는 id의 이미지다(같은 id를 먼저 보관했거나 방금 보관했다).
      return run((kept as { image: T }).image);
    },
    release() {
      epoch += 1;
      if (kept) port.dispose(kept.image);
      kept = null;
      port.clear?.();
    },
    held: () => kept?.id ?? null,
  };
}
