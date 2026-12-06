import type { PresetFraming } from "../../shared/preset/feedTypes";

/** 피드 구도 태그. 제목으로 추정하지 않는다. */
export type FramingKind = PresetFraming;

export type StyleFraming = {
  framing: FramingKind | null;
  people: number | null;
};

export type FrameSource = "photo" | "face";

export type StyleReference = {
  kind: "photo" | "face-sheet" | "body-sheet" | "face-only" | "need-body" | "waiting-body" | "blocked";
  /** 시트 참조. 일반 사진은 null이고 부모가 inputPath를 쓴다. */
  path: string | null;
  count: 0 | 1;
  faceEnabled: boolean;
  faceReason: string | null;
  primary: "make" | "pick-photo" | "pick-body" | "enroll" | "wait";
  primaryLabel: string;
  faceOnly: boolean;
};

export const untaggedFraming: StyleFraming = { framing: null, people: null };

export function framingOfStyle(style: { framing?: FramingKind | null; people?: number | null }): StyleFraming {
  return { framing: style.framing ?? null, people: style.people ?? null };
}

export function resolveStyleFraming(
  style: { framing?: FramingKind | null; people?: number | null },
  override?: StyleFraming | null,
): StyleFraming {
  return override ?? framingOfStyle(style);
}

const missingReason = "구도가 지정되지 않아 내 얼굴을 쓸 수 없어요";
const groupReason = "여러 사람 구도에는 내 얼굴을 쓸 수 없어요";

export function faceSlot(framing: StyleFraming): { enabled: boolean; reason: string | null } {
  if (framing.framing === null || framing.people === null || !Number.isInteger(framing.people) || framing.people < 1) {
    return { enabled: false, reason: missingReason };
  }
  if (framing.people !== 1) return { enabled: false, reason: groupReason };
  return { enabled: true, reason: null };
}

type FrameQuery = {
  framing: StyleFraming;
  source: FrameSource;
  inputPath: string | null;
  faceSheet: string | null;
  bodySheet: string | null;
  bodyPending: boolean;
};

export function styleReference(query: FrameQuery): StyleReference {
  const slot = faceSlot(query.framing);
  if (query.source === "photo" || !slot.enabled) return photoReference(query, slot);
  return faceReference(query, slot);
}

function photoReference(query: FrameQuery, slot: { enabled: boolean; reason: string | null }): StyleReference {
  const ready = Boolean(query.inputPath);
  return {
    kind: slot.enabled || query.source === "photo" ? "photo" : "blocked",
    path: null,
    count: ready ? 1 : 0,
    faceEnabled: slot.enabled,
    faceReason: slot.reason,
    primary: ready ? "make" : "pick-photo",
    primaryLabel: ready ? "만들기" : "사진 고르기",
    faceOnly: false,
  };
}

function faceReference(query: FrameQuery, slot: { enabled: boolean; reason: string | null }): StyleReference {
  const base = { faceEnabled: slot.enabled, faceReason: null, count: 1 as const, faceOnly: false };
  if (!query.faceSheet) {
    return { ...base, kind: "blocked", path: null, count: 0, primary: "enroll", primaryLabel: "내 얼굴 등록" };
  }
  if (query.framing.framing === "full" && query.bodyPending) {
    return { ...base, kind: "waiting-body", path: null, primary: "wait", primaryLabel: "체형 반영 중", faceOnly: true };
  }
  if (query.framing.framing === "full" && !query.bodySheet) {
    return { ...base, kind: "need-body", path: null, primary: "pick-body", primaryLabel: "체형 고르기", faceOnly: true };
  }
  if (query.framing.framing === "full" && query.bodySheet) {
    return { ...base, kind: "body-sheet", path: query.bodySheet, primary: "make", primaryLabel: "만들기" };
  }
  return { ...base, kind: "face-sheet", path: query.faceSheet, primary: "make", primaryLabel: "만들기" };
}

export function faceOnlyReference(faceSheet: string | null): StyleReference {
  return {
    kind: "face-only", path: faceSheet, count: faceSheet ? 1 : 0, faceEnabled: true, faceReason: null,
    primary: faceSheet ? "make" : "enroll", primaryLabel: "얼굴만으로 만들기", faceOnly: false,
  };
}
