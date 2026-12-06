/**
 * Runs the export leaves out by decision, whatever the run's own records say. The rules in `threadsRun.ts` find a person by the
 * names a run records; a name that appears only in a title (an actress, a drama character) cannot be found that way, so those runs
 * are listed here with the reason. The export report prints every entry that matched (`excluded_by_list`, reason as detail).
 * Add a run id and a reason to leave it out; remove the line to let it back in.
 */

export interface FeedExclusion {
  /** The run id (`runs/<id>`). */
  readonly id: string;
  /** Why it is left out; shown in the export report. */
  readonly reason: string;
}

export const FEED_EXCLUSIONS: readonly FeedExclusion[] = [
  { id: "2026-10-11-hanyuju", reason: "실존 인물 이름이 제목에 들어 있음(사용자 결정 2026-10-14)" },
  { id: "2026-10-12-ryeowon", reason: "실존 인물 이름이 제목에 들어 있음(사용자 결정 2026-10-14)" },
  // Published runs the feed layer cannot use today (the export's own reason is in each line). None of them is in the live feed.
  // Listed on purpose (Dev, PR #2 round 4, 2026-12-04) so feed-health-check.mjs does not report them on every run (exit 7).
  // A run on this list is left out whatever its records say: if its data is fixed later, remove its line to let it back in.
  { id: "2026-10-06-lunch", reason: "프롬프트가 한 변형으로 정해지지 않음(export 사유 prompt_ambiguous / multi_variant_prompt); 데이터는 그대로 두고 의도된 제외로 등록(2026-12-04)" },
  { id: "2026-11-30-morning", reason: "프롬프트가 한 변형으로 정해지지 않음(export 사유 prompt_ambiguous / multi_variant_prompt); 데이터는 그대로 두고 의도된 제외로 등록(2026-12-04)" },
  { id: "2026-11-12-ivory-ccd", reason: "공개할 모델 이름이 없음(export 사유 model_label_missing); 데이터는 그대로 두고 의도된 제외로 등록(2026-12-04)" },
];

/** Public display titles only; the original publication records stay unchanged. */
export const FEED_TITLE_OVERRIDES: Readonly<Record<string, string>> = {
  "2026-10-18-beauty": "여름 뷰티 특별편",
  "2026-10-23-bwwistfulfinal": "아련한 흑백 프로필 특별편",
};
