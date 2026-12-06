import { sameEdit, type EditValues } from "./editModel";

/** 되돌리기·다시 하기 기록. 순수 값이라 화면 없이 시험한다. */
export type History = { past: EditValues[]; future: EditValues[] };
export const emptyHistory: History = { past: [], future: [] };

/** 얼굴·체형 값만 뺀다. 색과 피부는 얼굴 번호와 상관없이 남긴다. */
export function withoutShape(edit: EditValues): EditValues {
  const next: EditValues = { ...edit, face: {}, body: {} };
  delete next.faceSides;
  return next;
}

export function recordEdit(history: History, next: EditValues, previous: EditValues): History {
  if (sameEdit(next, previous)) return history;
  return { past: [...history.past.slice(-49), previous], future: [] };
}

/** 한 단계 되돌린다. 되돌릴 것이 없으면 null. target이 되돌린 뒤의 값이다. */
export function undoEdit(history: History, current: EditValues): { history: History; target: EditValues } | null {
  const target = history.past.at(-1);
  return target ? { target, history: { past: history.past.slice(0, -1), future: [current, ...history.future] } } : null;
}

export function redoEdit(history: History, current: EditValues): { history: History; target: EditValues } | null {
  const target = history.future[0];
  return target ? { target, history: { past: [...history.past, current], future: history.future.slice(1) } } : null;
}

/** 기록 속 값에서 얼굴·체형을 뺀다. 검출이 달라 얼굴 번호가 어긋났으면 되돌리기로 옛 값이 돌아오지 않게 한다. */
export const withoutShapeHistory = (history: History): History => ({
  past: history.past.map(withoutShape), future: history.future.map(withoutShape),
});
