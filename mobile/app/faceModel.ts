/** S14~S18 내 얼굴의 상태와 자료 정의. 화면 코드 없이 reducer와 상수만 둔다. */
import { BEAUTY_IDS, DEFAULT_RETOUCH, MAKEUP_IDS, emptySheet, failSheet, requestSheet, settleSheet } from './faceSheet';
import type { EnrollmentBodySex, EnrollmentBodyType } from '../../shared/cloud/enrollment';
import type { BeautyId, FidelityId, MakeupId, SheetImage, SheetRequest, SheetResult } from './faceSheet';
import type { LocaleContextValue } from './i18n';
import type { TranslationKey } from './i18nCore';

export type { BeautyId, FidelityId, MakeupId };
export type FacePage = 14 | 15 | 16 | 17 | 18;

/** 서버 체형 키와 같은 값. 런타임에 shared/cloud를 끌어오지 않도록 타입만 가져온다. */
export type BodyId = EnrollmentBodyType;
/** 예전 체형 키(5단계와 그 뒤의 6종). 저장된 옛 기록을 읽을 때만 쓰고 새로 고르게 하지 않는다. */
export const LEGACY_BODY_IDS = [
  'slim', 'average', 'broad_shoulder', 'wide_hip', 'glamorous', 'athletic', 'xnarrow', 'narrow', 'medium', 'wide', 'xwide',
] as const;
export type LegacyBodyId = (typeof LEGACY_BODY_IDS)[number];

/** 성별은 키 접두사로 가른다(서버 enrollmentBodySex와 같은 규칙). */
export const bodySexOf = (body: BodyId): EnrollmentBodySex => (body.startsWith('m_') ? 'm' : 'f');

export const CUTS = [
  { label: '정면', guide: '얼굴을 원 안에 맞추고 카메라를 봐 주세요', done: '정면을 찍었어요. 다음은 왼쪽이에요.' },
  { label: '왼쪽 3/4', guide: '고개를 왼쪽으로 조금 돌려 주세요', done: '왼쪽을 찍었어요. 다음은 오른쪽이에요.' },
  { label: '오른쪽 3/4', guide: '고개를 오른쪽으로 조금 돌려 주세요', done: '오른쪽을 찍었어요. 확인 화면으로 가요.' },
] as const;

/** 화면에 보이는 순서의 다듬기 두 축. 이름과 설명은 번역 키 face.beauty.<값>(.desc), face.makeup.<값>(.desc)에 있다. */
export const BEAUTIES: ReadonlyArray<{ value: BeautyId }> = BEAUTY_IDS.map((value) => ({ value }));
export const MAKEUPS: ReadonlyArray<{ value: MakeupId }> = MAKEUP_IDS.map((value) => ({ value }));

export const FIDELITIES: ReadonlyArray<{ value: FidelityId; label: string }> = [
  { value: 'strict', label: '강하게 유지 (추천)' },
  { value: 'standard', label: '기본' },
];

export const BODY_SEXES: ReadonlyArray<EnrollmentBodySex> = ['f', 'm'];

/** 화면에 보이는 순서의 체형 16종. 이름과 설명은 번역 키 body.<값>, body.<값>.hint에 있다. */
export const BODIES: ReadonlyArray<{ value: BodyId }> = ([
  'f_skinny', 'f_slim', 'f_average', 'f_athletic', 'f_glamour', 'f_pear', 'f_chubby', 'f_plus',
  'm_skinny', 'm_slim', 'm_average', 'm_athletic', 'm_muscular', 'm_sturdy', 'm_chubby', 'm_heavy',
] as const).map((value) => ({ value }));

const isBodyId = (id: BodyId | LegacyBodyId): id is BodyId => BODIES.some((body) => body.value === id);

/** 옛 키는 이름 대신 '예전 체형'으로 보인다. */
export function bodyLabelKey(id: BodyId | LegacyBodyId): TranslationKey {
  return isBodyId(id) ? `body.${id}` : 'body.legacy';
}

export function bodyHintKey(id: BodyId): TranslationKey {
  return `body.${id}.hint`;
}

export function bodySexKey(sex: EnrollmentBodySex): TranslationKey {
  return `body.sex.${sex}`;
}

/** 예: '여성 · 보통'. 옛 키는 '예전 체형'. */
export function bodyName(t: LocaleContextValue['t'], id: BodyId | LegacyBodyId): string {
  return isBodyId(id) ? `${t(bodySexKey(bodySexOf(id)))} · ${t(bodyLabelKey(id))}` : t(bodyLabelKey(id));
}

/** 고른 체형이 다른 성별이면 지운다. */
export function keepBodyForSex(body: BodyId | null, sex: EnrollmentBodySex): BodyId | null {
  return body && bodySexOf(body) === sex ? body : null;
}

/** 같은 체형을 다시 누르면 선택을 해제(null)하고, 다른 체형을 누르면 그 체형을 고른다. */
export function toggleBodyChoice(current: BodyId | null, picked: BodyId): BodyId | null {
  return current === picked ? null : picked;
}

/** 외부에서 체형 값이 바뀔 때 보여 줄 성별 탭을 맞춘다. 탭 전환이나 선택 해제로 방금 비운 값이면 현재 탭을 유지한다. */
export function syncBodyPickerSex(
  currentSex: EnrollmentBodySex,
  previousValue: BodyId | null,
  nextValue: BodyId | null,
  clearedByPicker: boolean,
): EnrollmentBodySex {
  if (nextValue !== null) return bodySexOf(nextValue);
  if (previousValue !== null && !clearedByPicker) return 'f';
  return currentSex;
}

/** 기존 face-enrollment v1 저장 형식의 기본값. */
const LEGACY_REROLLS = 3;

export type FaceState = {
  agreed: boolean;
  shots: ReadonlyArray<string | null>;
  skipped: ReadonlyArray<boolean>;
  warnings: ReadonlyArray<string | null>;
  /** 다음 생성에 쓸 선택값(다듬기 정도). 보고 있는 결과의 정도는 result.beauty다. */
  beauty: BeautyId;
  /** 다음 생성에 쓸 선택값(메이크업). 보고 있는 결과의 택은 result.makeup이다. */
  makeup: MakeupId;
  /** 다음 생성에 쓸 얼굴 유지 강도. 보고 있는 결과의 강도는 result.fidelity다. */
  fidelity: FidelityId;
  rerolls: number;
  /** 지금 보고 있는 결과. 확정 전에는 스타일 참조로 쓰지 않는다. */
  result: SheetResult | null;
  pending: SheetRequest | null;
  sheetFailed: boolean;
  /** 사용자가 '이 얼굴로 등록'으로 확정한 시트. 스타일의 '내 얼굴' 참조는 이것만 쓴다. */
  confirmed: SheetResult | null;
  /** 확정이 받아들여진 횟수. 화면은 이 값이 늘어야 등록 흐름을 끝낸다. */
  confirmations: number;
  /** 생성 요청 누적 수. 요청 id로도 쓴다. */
  requests: number;
  /** 시험: 다음 생성 한 번을 실패시킨다. */
  failNext: boolean;
  body: BodyId | null;
};

export type FaceAction =
  | { type: 'agree'; value: boolean }
  | { type: 'setShot'; index: number; path: string; warning?: string | null }
  | { type: 'retake'; index: number }
  | { type: 'useFrontPhoto'; path: string }
  | { type: 'skipCut'; index: number }
  | { type: 'skipRemaining' }
  | { type: 'clearShots' }
  | { type: 'setBeauty'; value: BeautyId }
  | { type: 'setMakeup'; value: MakeupId }
  | { type: 'setFidelity'; value: FidelityId }
  | { type: 'requestSheet' }
  | { type: 'sheetReady'; id: number; image: SheetImage }
  | { type: 'sheetFailed'; id: number }
  | { type: 'setFailNext'; value: boolean }
  | { type: 'confirmSheet'; sheet: SheetResult }
  | { type: 'setBody'; value: BodyId | null }
  | { type: 'deleteAll' };

export const initialState: FaceState = {
  agreed: false,
  shots: [null, null, null],
  warnings: [null, null, null],
  skipped: [false, false, false],
  ...DEFAULT_RETOUCH,
  fidelity: 'strict',
  rerolls: LEGACY_REROLLS,
  ...emptySheet,
  confirmed: null,
  confirmations: 0,
  requests: 0,
  failNext: false,
  body: null,
};

export type FacePrompt = { signupInvited: boolean; skipped: boolean; enrolled: boolean };
export const initialFacePrompt: FacePrompt = { signupInvited: false, skipped: false, enrolled: false };

export function consentInvitesFace(prompt: FacePrompt, fromSignup: boolean) {
  return fromSignup && !prompt.signupInvited && !prompt.enrolled;
}

export function afterSignupConsent(prompt: FacePrompt): FacePrompt {
  return { ...prompt, signupInvited: true };
}

export function skipFacePrompt(prompt: FacePrompt): FacePrompt {
  return prompt.signupInvited && !prompt.enrolled ? { ...prompt, skipped: true } : prompt;
}

export function enrollFace(prompt: FacePrompt): FacePrompt {
  return { ...prompt, enrolled: true };
}

/** 카드 한 번은 이 메모리 세션만 본다. work.json의 faceCard는 계정이 아니라 결과 한 장의 표시다. */
export function shouldOfferFaceCard(prompt: FacePrompt) {
  return prompt.skipped && !prompt.enrolled;
}

function replaceAt<Item>(list: ReadonlyArray<Item>, index: number, value: Item): Item[] {
  return list.map((item, position) => (position === index ? value : item));
}

export function faceReducer(state: FaceState, action: FaceAction): FaceState {
  switch (action.type) {
    case 'agree':
      return { ...state, agreed: action.value };
    case 'setShot':
      return {
        ...state,
        shots: replaceAt(state.shots, action.index, action.path),
        warnings: replaceAt(state.warnings, action.index, action.warning ?? null),
        skipped: replaceAt(state.skipped, action.index, false),
      };
    case 'retake':
      return { ...state, shots: replaceAt(state.shots, action.index, null), skipped: replaceAt(state.skipped, action.index, false), warnings: replaceAt(state.warnings, action.index, null) };
    case 'useFrontPhoto':
      return { ...state, shots: [action.path, null, null], skipped: [false, true, true], warnings: initialState.warnings };
    case 'skipCut':
      return { ...state, skipped: replaceAt(state.skipped, action.index, true) };
    case 'skipRemaining':
      return state.shots[0] === null
        ? state
        : { ...state, skipped: state.shots.map((shot, idx) => (shot === null ? true : state.skipped[idx])) };
    case 'clearShots':
      return { ...state, ...emptySheet, shots: initialState.shots, skipped: initialState.skipped, warnings: initialState.warnings };
    case 'setBeauty':
      return { ...state, beauty: action.value };
    case 'setMakeup':
      return { ...state, makeup: action.value };
    case 'setFidelity':
      return { ...state, fidelity: action.value };
    case 'requestSheet':
      return requestSheet(state);
    case 'sheetReady':
      return settleSheet(state, action.id, action.image);
    case 'sheetFailed':
      return state.pending?.id === action.id ? { ...failSheet(state, action.id), failNext: false } : state;
    case 'setFailNext':
      return { ...state, failNext: action.value };
    case 'confirmSheet':
      // 누른 순간 화면에 있던 시트가 지금도 보고 있는 결과일 때만 확정한다.
      return state.result === action.sheet && !state.pending
        ? { ...state, confirmed: action.sheet, confirmations: state.confirmations + 1, body: null }
        : state;
    case 'setBody':
      return { ...state, body: action.value };
    case 'deleteAll':
      return { ...initialState, requests: state.requests, confirmations: state.confirmations };
  }
}

export function nextCutIndex(state: FaceState): number {
  return state.shots.findIndex((shot, index) => shot === null && !state.skipped[index]);
}

export type Notice = { tone: 'info' | 'error'; message: string };

export type FaceContext = {
  active: boolean;
  state: FaceState;
  dispatch: (action: FaceAction) => boolean;
  faceQuote: { remaining: number; amount: number; enough: boolean };
  bodyQuote: { remaining: number; amount: number; enough: boolean };
  job: { id: number; kind: 'face' | 'body'; status: 'pending' | 'done' | 'failed'; startedAt: number } | null;
  onBrowse: () => void;
  onBuyCredits: () => void;
  styleTitle: string | null;
  styleCover: string | null;
  notice: Notice | null;
  setNotice: (notice: Notice | null) => void;
  picking: boolean;
  takeCut: (index: number) => Promise<void>;
  pickSinglePhoto: () => Promise<void>;
  open: (page: FacePage) => void;
  back: () => void;
  finish: () => void;
  bodyDone: (body: BodyId | null) => void;
};
