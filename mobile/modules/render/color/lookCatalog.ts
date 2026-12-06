/**
 * 모바일 룩 10개의 목록과 표 로더(ED-3). 표는 scripts/mobile-looks/bake-looks.mjs가 구워 looks/ 아래에 둔다.
 * 파일은 .cube가 아니라 같은 값을 64³ RGB8 base64로 굳힌 모듈이다(.cube는 한 개 약 7MB라 저장소에 두지 않는다).
 * 앱 로더 규약은 lookLut.ts 그대로다: 레이어 = B, 행 = G, 열 = R, 입력·출력은 sRGB 부호화 값이다.
 * 출처와 라이선스: 직접 만든 절차 생성 표라 외부 라이선스가 없다.
 *
 * 이 파일은 RN·Skia를 import하지 않는다(node 시험 대상). SkImage로 올리는 일은 mobile/app/photoEngine.ts의 lookCache 포트(makeLutImageFromPacked)가 한다.
 */

import { LOOK_DATA_LOADERS, LOOK_SHA256, type LookId } from "./looks/generated";
import { LUT_SIZE } from "./lookLut";

export type { LookId };
/** 편집 상태의 룩. strength는 0..100이다(레시피 look.strength와 같은 단위). */
export type LookSelection = { id: LookId; strength: number };

/** 색감 탭에 보이는 순서. 센 룩(피부 hue·채도 변화가 큰 골든·복숭아)은 기본 강도 60, 나머지는 100이다. */
export const LOOKS: readonly { id: LookId; defaultStrength: number }[] = [
  { id: "clear", defaultStrength: 100 },
  { id: "peach", defaultStrength: 60 },
  { id: "cream", defaultStrength: 100 },
  { id: "dew", defaultStrength: 100 },
  { id: "film", defaultStrength: 100 },
  { id: "matte", defaultStrength: 100 },
  { id: "cool", defaultStrength: 100 },
  { id: "golden", defaultStrength: 60 },
  { id: "cinema", defaultStrength: 100 },
  { id: "mono", defaultStrength: 100 },
];

export const LOOK_IDS: readonly LookId[] = LOOKS.map(({ id }) => id);

export function isLookId(value: unknown): value is LookId {
  return typeof value === "string" && (LOOK_IDS as readonly string[]).includes(value);
}

export function defaultLookSelection(id: LookId): LookSelection {
  const entry = LOOKS.find((look) => look.id === id);
  return { id, strength: entry?.defaultStrength ?? 100 };
}

export const lookSha256 = (id: LookId): string => LOOK_SHA256[id];

/** 레시피의 look이 앱이 가진 표와 같은 것인지. id가 같아도 표 해시가 다르면 같은 룩으로 되살릴 수 없다. */
export const isKnownLook = (look: { id: string; sha256: string }): look is { id: LookId; sha256: string } =>
  isLookId(look.id) && LOOK_SHA256[look.id] === look.sha256;

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const DECODE = (() => {
  const table = new Int16Array(65536).fill(-1); // charCodeAt은 최대 65535라 범위 밖 글자도 -1로 걸린다
  for (let i = 0; i < BASE64.length; i += 1) table[BASE64.charCodeAt(i)] = i;
  return table;
})();

const TABLE_BYTES = LUT_SIZE ** 3 * 3;

/**
 * base64 RGB8 표를 RGBA8 계층 배열(알파 255)로 푼다. atob에 기대지 않고 한 번에 푼다(표본마다 4바이트로 늘리는 일까지 한 루프).
 * 길이나 글자가 틀리면 던진다 — 잘린 표를 조용히 그리지 않는다.
 */
export function decodeLookTable(base64: string): Uint8Array {
  if (base64.length !== (TABLE_BYTES / 3) * 4) throw new Error("룩 표 길이가 맞지 않아요");
  const out = new Uint8Array(LUT_SIZE ** 3 * 4);
  let o = 0;
  for (let i = 0; i < base64.length; i += 4) {
    const a = DECODE[base64.charCodeAt(i)];
    const b = DECODE[base64.charCodeAt(i + 1)];
    const c = DECODE[base64.charCodeAt(i + 2)];
    const d = DECODE[base64.charCodeAt(i + 3)];
    if ((a | b | c | d) < 0) throw new Error("룩 표에 base64가 아닌 글자가 있어요");
    // 세 바이트 = 한 표본의 R, G, B. 4글자가 한 표본이고 패딩은 없다(786432는 3의 배수).
    out[o] = (a << 2) | (b >> 4);
    out[o + 1] = ((b & 15) << 4) | (c >> 2);
    out[o + 2] = ((c & 3) << 6) | d;
    out[o + 3] = 255;
    o += 4;
  }
  return out;
}

const KEPT_TABLES = 3;
/** 푼 표를 최근 쓴 순서로 3개까지 쥔다(1MB씩, 약 3MB). 편집기를 닫으면 clearLookTables가 비운다. 룩 칩을 오가며 비교할 때 매번 푸는 약 40ms(시뮬레이터)를 아낀다. */
const kept = new Map<LookId, Promise<Uint8Array>>();

/** 룩 표를 RGBA8 계층 배열로 읽는다(처음 부를 때 해당 모듈을 올린다). 돌려준 배열은 고쳐 쓰지 않는다(여러 호출이 같은 것을 받는다). */
export function loadLookTable(id: LookId): Promise<Uint8Array> {
  const hit = kept.get(id);
  if (hit) {
    kept.delete(id);
    kept.set(id, hit);
    return hit;
  }
  const loading = LOOK_DATA_LOADERS[id]().then(decodeLookTable);
  kept.set(id, loading);
  // 실패는 쥐지 않는다. 다음 호출이 다시 시도한다.
  loading.catch(() => { if (kept.get(id) === loading) kept.delete(id); });
  if (kept.size > KEPT_TABLES) kept.delete(kept.keys().next().value as LookId);
  return loading;
}

/** 쥐고 있는 푼 표를 모두 놓는다. 이미 돌려준 배열은 호출자가 쥔 동안 살아 있다. */
export function clearLookTables() {
  kept.clear();
}
