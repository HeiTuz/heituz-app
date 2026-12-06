/** 표시 이름이 없을 때 쓰는 일반 이름. 내부 planId는 화면에 내지 않는다. */
const PLAN_FALLBACK: Readonly<Record<string, string>> = { ko: "플랜", en: "Plan", "zh-Hans": "方案", "zh-Hant": "方案" };

/** 화면에 보일 플랜 이름: 현재 로케일의 표시 이름, 없으면 일반 이름(planId는 내부 값이라 보이지 않는다). zod 없이 렌더러가 import할 수 있게 따로 둔다. */
export function planNameOf(option: { readonly planId: string; readonly names?: Readonly<Partial<Record<string, string>>> | undefined }, locale: string): string {
  return option.names?.[locale] ?? PLAN_FALLBACK[locale] ?? "Plan";
}
