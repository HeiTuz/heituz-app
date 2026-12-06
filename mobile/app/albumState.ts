// S6과 S8이 공유하는 사진첩 상태. 화면은 이 값만 그린다.

export type AlbumAccess = "disconnected" | "prompt" | "full" | "limited" | "denied";

export type AlbumPhase =
  | "disconnected"
  | "prompt"
  | "full"
  | "limited"
  | "denied"
  | "empty"
  | "loading"
  | "failed";

export type AlbumPhoto = {
  id: string;
  label: string;
  path: string;
  createdAt: number;
};

export type AlbumSample = {
  id: string;
  label: string;
  path: string;
};

export type SettingsReturn = "full" | "limited" | "denied" | "disconnected";

export type AlbumModel = {
  access: AlbumAccess;
  allowedIds: readonly string[];
  loading: boolean;
  error: string | null;
  awaitingSettings: boolean;
  editingLimit: boolean;
  trialHold: boolean;
};

export const albumCopy = {
  disconnected: "사진첩을 연결하면 기기 사진을 여기서 바로 고를 수 있어요",
  connect: "사진첩 연결",
  pick: "모든 사진에서 고르기",
  denied: "설정에서 사진 접근을 켜면 여기서 바로 고를 수 있어요",
  settings: "설정 열기",
  empty: "보이는 사진이 없어요",
  changeVisible: "보이는 사진 바꾸기",
  failed: "사진첩을 읽지 못했어요.",
  retry: "다시 시도",
  allowAll: "모든 사진 허용",
  allowSome: "선택한 사진",
  allowNone: "허용 안 함",
  applyLimit: "이 사진만 허용",
  thumb: "썸네일을 읽지 못했어요.",
} as const;

export const recentAlbumCount = 6;

export function initialAlbumModel(): AlbumModel {
  return {
    access: "disconnected",
    allowedIds: [],
    loading: false,
    error: null,
    awaitingSettings: false,
    editingLimit: false,
    trialHold: false,
  };
}

export type SampleRead =
  | { ok: true; samples: readonly AlbumSample[] }
  | { ok: false; error: string };

export function classifySampleText(exists: boolean, text: string): SampleRead {
  if (!exists) return { ok: true, samples: [] };
  try {
    const value: unknown = JSON.parse(text);
    if (!Array.isArray(value) || value.some((item) => !isSampleRecord(item))) return { ok: false, error: albumCopy.failed };
    return { ok: true, samples: value.map((item) => ({ id: item.name, label: item.label, path: item.name })) };
  } catch {
    return { ok: false, error: albumCopy.failed };
  }
}

function isSampleRecord(value: unknown): value is { name: string; label: string } {
  if (value === null || typeof value !== "object") return false;
  const record = value as { name?: unknown; label?: unknown };
  return typeof record.name === "string" && /^[^/\\]+\.(png|jpg|heic)$/i.test(record.name) && typeof record.label === "string";
}

/** list.json에서 뒤에 있는 항목이 최신이다. 화면은 전체를 최신순으로만 둔다. */
export function photosFromSamples(samples: readonly AlbumSample[]): AlbumPhoto[] {
  return samples.map((sample, index) => ({
    id: sample.id,
    label: sample.label,
    path: sample.path,
    createdAt: index + 1,
  }));
}

export function newestFirst(photos: readonly AlbumPhoto[]): AlbumPhoto[] {
  return [...photos].sort((left, right) => right.createdAt - left.createdAt || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
}

function granted(model: AlbumModel): boolean {
  return model.access === "full" || model.access === "limited";
}

export function visiblePhotos(model: AlbumModel, photos: readonly AlbumPhoto[]): AlbumPhoto[] {
  const ordered = newestFirst(photos);
  if (model.access === "full") return ordered;
  if (model.access === "limited") {
    const allowed = new Set(model.allowedIds);
    return ordered.filter((photo) => allowed.has(photo.id));
  }
  return [];
}

export function recentPhotos(model: AlbumModel, photos: readonly AlbumPhoto[]): AlbumPhoto[] {
  return visiblePhotos(model, photos).slice(0, recentAlbumCount);
}

export function albumPhase(model: AlbumModel, photos: readonly AlbumPhoto[]): AlbumPhase {
  if (model.access === "disconnected") return "disconnected";
  if (model.access === "prompt") return "prompt";
  if (model.access === "denied") return "denied";
  if (model.loading) return "loading";
  if (model.error) return "failed";
  return visiblePhotos(model, photos).length === 0 ? "empty" : model.access;
}

export function shouldLoadThumbnail(id: string, visibleIds: ReadonlySet<string>): boolean {
  return visibleIds.has(id);
}

export function requestConnect(model: AlbumModel): AlbumModel {
  if (model.access !== "disconnected" && model.access !== "denied") return model;
  return { ...model, access: "prompt", error: null, loading: false, awaitingSettings: false, editingLimit: false };
}

export function grantFull(model: AlbumModel): AlbumModel {
  if (model.access !== "prompt") return model;
  return { ...model, access: "full", allowedIds: [], loading: true, error: null, awaitingSettings: false, editingLimit: false, trialHold: false };
}

export function grantLimited(model: AlbumModel, ids: readonly string[]): AlbumModel {
  if (model.access !== "prompt") return model;
  return {
    ...model,
    access: "limited",
    allowedIds: [...new Set(ids)],
    loading: true,
    error: null,
    awaitingSettings: false,
    editingLimit: false,
    trialHold: false,
  };
}

export function denyAccess(model: AlbumModel): AlbumModel {
  if (model.access !== "prompt") return model;
  return { ...model, access: "denied", loading: false, error: null, awaitingSettings: false, editingLimit: false };
}

export function finishLoad(model: AlbumModel): AlbumModel {
  if (!granted(model)) return model;
  return { ...model, loading: false };
}

export function failRead(model: AlbumModel, message: string = albumCopy.failed): AlbumModel {
  if (!granted(model)) return model;
  return { ...model, loading: false, error: message };
}

export function retryRead(model: AlbumModel): AlbumModel {
  if (!granted(model)) return model;
  return { ...model, loading: true, error: null, trialHold: false };
}

export function beginLimitEdit(model: AlbumModel): AlbumModel {
  if (model.access !== "limited" && model.access !== "full") return model;
  return { ...model, editingLimit: true };
}

export function replaceLimit(model: AlbumModel, ids: readonly string[]): AlbumModel {
  if (model.access === "prompt") return grantLimited(model, ids);
  if (model.access !== "limited" && model.access !== "full") return model;
  return {
    ...model,
    access: "limited",
    allowedIds: [...new Set(ids)],
    loading: true,
    error: null,
    editingLimit: false,
    trialHold: false,
  };
}

export function beginLimitedPick(model: AlbumModel): AlbumModel {
  if (model.access !== "prompt") return model;
  return { ...model, editingLimit: true };
}

export function openSettings(model: AlbumModel): AlbumModel {
  if (model.access !== "denied") return model;
  return { ...model, awaitingSettings: true };
}

export function returnFromSettings(
  model: AlbumModel,
  next: SettingsReturn,
  ids: readonly string[] = model.allowedIds,
): AlbumModel {
  if (!model.awaitingSettings) return model;
  const cleared = { ...model, awaitingSettings: false };
  if (next === "full") return { ...cleared, access: "full", allowedIds: [], loading: true, error: null, editingLimit: false, trialHold: false };
  if (next === "limited") {
    return { ...cleared, access: "limited", allowedIds: [...new Set(ids)], loading: true, error: null, editingLimit: false, trialHold: false };
  }
  if (next === "denied") return { ...cleared, access: "denied", loading: false, error: null, editingLimit: false };
  return initialAlbumModel();
}

export function holdLoading(model: AlbumModel): AlbumModel {
  if (!granted(model)) return model;
  return { ...model, loading: true, error: null, trialHold: true };
}

export function settleRead(model: AlbumModel, read: SampleRead): AlbumModel {
  if (!granted(model)) return model;
  if (model.trialHold) return { ...model, loading: true, error: null };
  if (!read.ok) return failRead(model, read.error);
  return finishLoad(model);
}

export function markThumbFailure(failed: readonly string[], id: string): string[] {
  return failed.includes(id) ? [...failed] : [...failed, id];
}

export function clearThumbFailure(failed: readonly string[], id: string): string[] {
  return failed.filter((item) => item !== id);
}

export function choiceFromRead(read: SampleRead): { error: string | null; samples: readonly AlbumSample[] } {
  if (!read.ok) return { error: read.error, samples: [] };
  return { error: null, samples: read.samples };
}
