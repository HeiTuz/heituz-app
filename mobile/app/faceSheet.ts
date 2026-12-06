/**
 * S15↔S16 얼굴 시트 한 장의 상태 전이. 보고 있는 결과, 다음 생성에 쓸 선택값, 확정한 시트를 따로 둔다.
 * 결과는 만든 당시의 촬영 컷과 다듬기(두 축)를 함께 들고 있어 이후 선택이 바뀌어도 섞이지 않는다.
 */
import type { EnrollmentBeauty, EnrollmentMakeup } from '../../shared/cloud/enrollment';
import type { BodyId } from './faceModel';

/**
 * 다듬기는 두 축이다. 다듬기 정도(외모 미화의 양)와 메이크업. 서버 얼굴 시트 템플릿의 beauty·makeup 선택값과 같은 id다.
 * 앱은 문장을 갖지 않는다. 런타임에 shared/cloud를 끌어오지 않도록 타입만 가져온다.
 */
export type BeautyId = EnrollmentBeauty;
export type MakeupId = EnrollmentMakeup;
export type Retouch = { beauty: BeautyId; makeup: MakeupId };
export const BEAUTY_IDS: ReadonlyArray<BeautyId> = ['original', 'natural', 'pretty'];
export const MAKEUP_IDS: ReadonlyArray<MakeupId> = ['keep', 'remove', 'add'];
/** 기본값. 예전 기본(none)과 같은 의미다. */
export const DEFAULT_RETOUCH: Retouch = { beauty: 'original', makeup: 'keep' };

/** 옛 4단계 값은 저장된 기록과 시험 표본을 읽을 때만 남아 있다. 서버 LEGACY_RETOUCH_AXES와 같은 대응표다. */
const LEGACY_STRENGTH_AXES: Readonly<Record<string, Retouch>> = {
  none: { beauty: 'original', makeup: 'keep' },
  bare: { beauty: 'natural', makeup: 'remove' },
  r1: { beauty: 'natural', makeup: 'keep' },
  r2: { beauty: 'pretty', makeup: 'keep' },
};

/** 저장된 기록에서 두 축을 읽는다. 두 축이 있으면 그대로, 옛 strength만 있으면 대응표로 바꾼다. 둘 다 아니면 null. */
export function readRetouch(value: unknown): Retouch | null {
  if (value === null || typeof value !== 'object') return null;
  const { beauty, makeup, strength } = value as { beauty?: unknown; makeup?: unknown; strength?: unknown };
  if (BEAUTY_IDS.some((id) => id === beauty) && MAKEUP_IDS.some((id) => id === makeup)) return { beauty: beauty as BeautyId, makeup: makeup as MakeupId };
  if (typeof strength === 'string' && Object.prototype.hasOwnProperty.call(LEGACY_STRENGTH_AXES, strength)) return { ...LEGACY_STRENGTH_AXES[strength]! };
  return null;
}

export const sameRetouch = (left: Retouch, right: Retouch) => left.beauty === right.beauty && left.makeup === right.makeup;

/** 얼굴 유지 강도. 서버 얼굴 시트 템플릿의 fidelity 선택값과 같은 id다. */
export type FidelityId = 'standard' | 'strict';
export type Shots = ReadonlyArray<string | null>;

/** 서버 얼굴 시트 템플릿 옵션. 체형을 고르지 않았으면 build 키를 생략한다. */
export function faceSheetOptions(retouch: Retouch, fidelity: FidelityId = 'strict', build?: BodyId | null) {
  return { beauty: retouch.beauty, makeup: retouch.makeup, fidelity, ...(build ? { build } : {}) };
}

/** recorded는 같은 시험 사진으로 예전에 실제 생성해 둔 시트, preview는 생성 결과가 아닌 정면 사진이다. */
export type SheetOrigin = 'recorded' | 'preview';
export type SheetImage = { path: string; origin: SheetOrigin };
export type SheetResult = SheetImage & Retouch & { shots: Shots; fidelity?: FidelityId };
export type SheetRequest = Retouch & { id: number; shots: Shots; fidelity?: FidelityId };

export type SheetState = Retouch & {
  shots: Shots;
  skipped: ReadonlyArray<boolean>;
  fidelity: FidelityId;
  result: SheetResult | null;
  pending: SheetRequest | null;
  sheetFailed: boolean;
  confirmed: SheetResult | null;
  requests: number;
};

export const emptySheet = { result: null, pending: null, sheetFailed: false } as const;

export function shotsReady(state: Pick<SheetState, 'shots' | 'skipped'>) {
  return state.shots[0] !== null && state.shots.every((shot, index) => shot !== null || state.skipped[index]);
}

export function sameShots(left: Shots, right: Shots) {
  return left.length === right.length && left.every((shot, index) => shot === right[index]);
}

/** 보고 있는 결과가 지금의 촬영 컷·다듬는 정도·유지 강도 그대로인지. 같으면 다시 만들 이유가 없다. */
export function resultIsCurrent(state: Pick<SheetState, 'result' | 'shots' | 'beauty' | 'makeup' | 'fidelity'>) {
  return state.result !== null
    && sameRetouch(state.result, state)
    && (state.result.fidelity ?? 'standard') === state.fidelity
    && sameShots(state.result.shots, state.shots);
}

export function canRequestSheet(state: SheetState) {
  return state.pending === null && shotsReady(state);
}

/** 생성 요청. 진행 중이거나 컷이 덜 찼으면 상태를 그대로 돌려준다. */
export function requestSheet<State extends SheetState>(state: State): State {
  if (!canRequestSheet(state)) return state;
  const requests = state.requests + 1;
  return { ...state, requests, sheetFailed: false, pending: { id: requests, shots: state.shots, beauty: state.beauty, makeup: state.makeup, fidelity: state.fidelity } };
}

/** 완료. 지난 요청의 응답은 버린다. */
export function settleSheet<State extends SheetState>(state: State, id: number, image: SheetImage): State {
  const request = state.pending;
  if (!request || request.id !== id) return state;
  return {
    ...state,
    pending: null,
    result: { ...image, shots: request.shots, beauty: request.beauty, makeup: request.makeup, ...(request.fidelity ? { fidelity: request.fidelity } : {}) },
  };
}

/** 실패. 직전 결과와 촬영 컷은 그대로 둔다. */
export function failSheet<State extends SheetState>(state: State, id: number): State {
  if (state.pending?.id !== id) return state;
  return { ...state, pending: null, sheetFailed: true };
}

export type RecordedSheet = Retouch & { path: string; subject: string };

/**
 * 시험용 결과 고르기. 요청의 모든 컷이 기록의 입력 사진과 같고 다듬기(두 축)가 같을 때만 기록 시트를 쓴다.
 * 다른 사진에는 기록 시트를 붙이지 않고 그 사람의 정면 사진을 미리보기로 돌려준다.
 */
export function pickTrialSheet(request: SheetRequest, recorded: ReadonlyArray<RecordedSheet>): SheetImage | null {
  const front = request.shots[0];
  if (!front) return null;
  const match = recorded.find((sheet) => sameRetouch(sheet, request) &&
    request.shots.every((shot) => shot === null || shot === sheet.subject));
  return match ? { path: match.path, origin: 'recorded' } : { path: front, origin: 'preview' };
}

/** 이미 지나온 화면으로 가면 그 화면까지 되돌아가 뒤로 가기가 쌓이지 않는다. */
export function openFacePage<Page>(pages: ReadonlyArray<Page>, next: Page): Page[] {
  const at = pages.indexOf(next);
  return at >= 0 ? pages.slice(0, at + 1) : [...pages, next];
}
