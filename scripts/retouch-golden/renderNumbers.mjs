// 렌더 매니페스트의 숫자 중 비트로 기록한 값만 원래 실수로 복원한다.
export function parseRenderManifest(text) {
  return JSON.parse(text, (_, value) => {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, "f64")) return value;
    if (Object.keys(value).length !== 1 || !/^0x[0-9a-f]{16}$/.test(value.f64)) {
      throw new Error("렌더 매니페스트의 실수 비트 표기를 확인하세요");
    }
    return Buffer.from(value.f64.slice(2), "hex").readDoubleBE();
  });
}
