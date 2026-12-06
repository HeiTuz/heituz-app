/** 폐기된 Grok 모델을 저장 선택과 요청에서 현재 모델로 복원한다. */
const LEGACY_GROK_IMAGE_MODELS: ReadonlyMap<string, string> = new Map([
  ["grok-imagine-image-quality", "grok-imagine-image-2.0"],
]);

export function migrateGrokImageModel(model: string): string {
  return LEGACY_GROK_IMAGE_MODELS.get(model) ?? model;
}
