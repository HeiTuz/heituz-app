import { BODIES, CUTS, FIDELITIES, LEGACY_BODY_IDS, initialState, type BodyId, type FaceState, type FidelityId, type LegacyBodyId } from "./faceModel";
import { readRetouch, sameRetouch, type SheetResult } from "./faceSheet";

export type FaceEnrollment = { state: FaceState; bodySheet: string | null };

export type FaceStorageFiles = {
  list: () => string[];
  uri: (name: string) => string;
  hasImage: (name: string) => boolean;
  copy: (source: string, name: string) => void;
  read: (name: string) => string;
  write: (name: string, text: string) => void;
  rename: (source: string, target: string) => void;
  remove: (name: string) => void;
};

type StoredFace = Pick<FaceState, "agreed" | "shots" | "warnings" | "skipped" | "beauty" | "makeup" | "rerolls" | "confirmed"> & {
  body: BodyId | LegacyBodyId | null;
  fidelity?: FidelityId;
};
type Manifest = { version: 1; face: StoredFace; bodySheet: string | null };

const manifestName = /^state-(\d{16})\.json$/;
const stagingName = /^state-(\d{16})\.tmp$/;
const imageName = /^(shot|confirmed|body)-(\d{16})-\d+\.(?:avif|gif|heic|heif|jpe?g|png|webp|img)$/;
const empty: Manifest = {
  version: 1,
  face: {
    agreed: false, shots: initialState.shots, warnings: initialState.warnings, skipped: initialState.skipped,
    beauty: initialState.beauty, makeup: initialState.makeup, rerolls: initialState.rerolls, confirmed: null, body: null,
  },
  bodySheet: null,
};
let lastGeneration = 0;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isImageName(value: unknown, role: "shot" | "confirmed" | "body"): value is string {
  return typeof value === "string" && imageName.exec(value)?.[1] === role;
}

function isCutList<T>(value: unknown, check: (entry: unknown) => entry is T): value is T[] {
  return Array.isArray(value) && value.length === CUTS.length && value.every(check);
}

function isShot(value: unknown): value is string | null {
  return value === null || isImageName(value, "shot");
}

function isFidelity(value: unknown): value is FidelityId {
  return FIDELITIES.some((option) => option.value === value);
}

function isConfirmed(value: unknown): value is SheetResult {
  return isRecord(value) && isImageName(value.path, "confirmed") && isCutList(value.shots, isShot) &&
    readRetouch(value) !== null && (value.fidelity === undefined || isFidelity(value.fidelity)) &&
    (value.origin === "recorded" || value.origin === "preview");
}

function isStoredFace(value: unknown): value is StoredFace {
  return isRecord(value) && typeof value.agreed === "boolean" && isCutList(value.shots, isShot) &&
    isCutList(value.warnings, (entry): entry is string | null => entry === null || typeof entry === "string") &&
    isCutList(value.skipped, (entry): entry is boolean => typeof entry === "boolean") &&
    readRetouch(value) !== null && (value.fidelity === undefined || isFidelity(value.fidelity)) &&
    typeof value.rerolls === "number" && Number.isSafeInteger(value.rerolls) &&
    value.rerolls >= 0 && value.rerolls <= initialState.rerolls &&
    (value.confirmed === null || isConfirmed(value.confirmed)) &&
    (value.body === null || BODIES.some((option) => option.value === value.body) ||
      (LEGACY_BODY_IDS as ReadonlyArray<unknown>).includes(value.body));
}

// 옛 앱이 저장한 기록은 4단계 strength만 갖고 있다. 두 축으로 바꿔 읽고, 새로 저장할 때는 두 축만 쓴다.
function withRetouch(value: unknown): unknown {
  const retouch = readRetouch(value);
  return isRecord(value) && retouch ? { ...value, ...retouch } : value;
}

function upgradeFace(value: unknown): unknown {
  const face = withRetouch(value);
  return isRecord(face) ? { ...face, confirmed: withRetouch(face.confirmed) } : face;
}

function readManifest(files: FaceStorageFiles, name: string): Manifest {
  const value: unknown = JSON.parse(files.read(name));
  const face = isRecord(value) ? upgradeFace(value.face) : null;
  if (isRecord(value) && value.version === 1 && isStoredFace(face) &&
      (value.bodySheet === null || isImageName(value.bodySheet, "body"))) {
    return { version: 1, face, bodySheet: value.bodySheet };
  }
  throw new Error("등록자료 저장 형식을 읽을 수 없어요.");
}

function isEmpty({ face, bodySheet }: Manifest) {
  return !face.agreed && face.shots.every((shot) => shot === null) &&
    face.warnings.every((warning) => warning === null) && face.skipped.every((skip) => !skip) &&
    sameRetouch(face, initialState) && (face.fidelity ?? initialState.fidelity) === initialState.fidelity &&
    face.rerolls === initialState.rerolls &&
    face.confirmed === null && face.body === null && bodySheet === null;
}

function latest(names: string[]) {
  return names.filter((name) => manifestName.test(name)).sort().at(-1);
}

function nextGeneration(names: string[]) {
  const diskGeneration = names.reduce((max, name) => {
    const generation = Number(manifestName.exec(name)?.[1] ?? stagingName.exec(name)?.[1] ?? imageName.exec(name)?.[2] ?? 0);
    return Number.isSafeInteger(generation) ? Math.max(max, generation) : max;
  }, 0);
  const next = Math.max(Date.now(), lastGeneration + 1, diskGeneration + 1);
  if (!Number.isSafeInteger(next)) throw new Error("등록자료 저장 번호가 범위를 벗어났어요.");
  lastGeneration = next;
  return String(lastGeneration).padStart(16, "0");
}

function existingImage(files: FaceStorageFiles, name: string | null) {
  return name && files.hasImage(name) ? name : null;
}

function restore(files: FaceStorageFiles, manifest: Manifest, runtime?: FaceState): FaceEnrollment {
  const { face, bodySheet } = manifest;
  const uri = (name: string | null) => name ? files.uri(name) : null;
  const shots = face.shots.map((name) => uri(existingImage(files, name)));
  const confirmed = face.confirmed;
  const state = runtime ?? {
    ...initialState, agreed: face.agreed, beauty: face.beauty, makeup: face.makeup,
    fidelity: face.fidelity ?? initialState.fidelity, rerolls: face.rerolls,
    body: BODIES.find((option) => option.value === face.body)?.value ?? null,
    warnings: face.warnings.map((warning, index) => shots[index] ? warning : null),
    skipped: face.skipped.map((skip, index) => face.shots[index] && !shots[index] ? false : skip),
  };
  const sheet = confirmed && files.hasImage(confirmed.path) ? {
    origin: confirmed.origin, beauty: confirmed.beauty, makeup: confirmed.makeup,
    ...(confirmed.fidelity ? { fidelity: confirmed.fidelity } : {}),
    path: files.uri(confirmed.path),
    shots: confirmed.shots.map((name, index) => name === face.shots[index] ? shots[index] : null),
  } : null;
  return {
    state: { ...state, shots, confirmed: sheet },
    bodySheet: uri(existingImage(files, bodySheet)),
  };
}

function managedNames(files: FaceStorageFiles, names: string[]) {
  return new Map(names.filter((name) => imageName.test(name)).map((name) => [files.uri(name), name]));
}

function removeManaged(files: FaceStorageFiles, names: string[]) {
  let removed = true;
  for (const name of names) {
    if (!imageName.test(name) && !manifestName.test(name) && !stagingName.test(name)) continue;
    try {
      files.remove(name);
    } catch {
      // 확정된 저장 상태는 유지하고 다음 저장 또는 로딩에서 다시 정리한다.
      removed = false;
    }
  }
  return removed;
}

function cleanup(files: FaceStorageFiles, enrollment: FaceEnrollment, names: string[], committed: string | undefined, deleted: boolean) {
  const { state, bodySheet } = enrollment;
  const live = new Set([
    ...state.shots, state.confirmed?.path, bodySheet,
    ...(state.pending?.shots ?? []), state.result?.path,
  ]);
  const stale = names.filter((name) => name !== committed && (!imageName.test(name) || !live.has(files.uri(name))));
  // 삭제 표시는 이전 메타데이터와 이미지가 모두 제거될 때까지 남겨 복구 시 부활을 막는다.
  if (removeManaged(files, stale) && deleted && committed) removeManaged(files, [committed]);
}

function stageEnrollment(files: FaceStorageFiles, state: FaceState, bodySheet: string | null,
  names: string[], generation: string, staged: string[]): Manifest {
  const managed = managedNames(files, names);
  const shotsBySource = new Map<string, string>();
  const copy = (path: string, role: "shot" | "confirmed" | "body") => {
    const previous = managed.get(path);
    if (isImageName(previous, role) && files.hasImage(previous)) return previous;
    const extension = /\.(avif|gif|heic|heif|jpe?g|png|webp)(?:[?#]|$)/i.exec(path)?.[1].toLowerCase() ?? "img";
    const name = `${role}-${generation}-${staged.length}.${extension}`;
    staged.push(name);
    files.copy(path, name);
    if (!files.hasImage(name)) throw new Error("등록자료 이미지를 복사하지 못했어요.");
    return name;
  };
  const shots = state.shots.map((path) => {
    if (!path) return null;
    const name = shotsBySource.get(path) ?? copy(path, "shot");
    shotsBySource.set(path, name);
    return name;
  });
  const confirmed = state.confirmed;
  return {
    version: 1,
    face: {
      agreed: state.agreed, shots, warnings: state.warnings, skipped: state.skipped,
      beauty: state.beauty, makeup: state.makeup, fidelity: state.fidelity, rerolls: state.rerolls, body: state.body,
      confirmed: confirmed ? {
        ...confirmed, path: copy(confirmed.path, "confirmed"),
        shots: confirmed.shots.map((shot, index) => shot === state.shots[index] ? shots[index] : null),
      } : null,
    },
    bodySheet: bodySheet ? copy(bodySheet, "body") : null,
  };
}

export function createFaceStorage(files: FaceStorageFiles) {
  return {
    load(): FaceEnrollment {
      const names = files.list();
      const committed = latest(names);
      const manifest = committed ? readManifest(files, committed) : empty;
      const enrollment = restore(files, manifest);
      cleanup(files, enrollment, names, committed, isEmpty(manifest));
      return enrollment;
    },
    save(state: FaceState, bodySheet: string | null): FaceEnrollment {
      const names = files.list();
      const previous = latest(names);
      const generation = nextGeneration(names);
      let committed = previous;
      const temporary = `state-${generation}.tmp`;
      const staged: string[] = [];
      let enrollment: FaceEnrollment;
      let deleted: boolean;
      try {
        const manifest = stageEnrollment(files, state, bodySheet, names, generation, staged);
        if (!isStoredFace(manifest.face)) throw new Error("등록자료 상태를 저장할 수 없어요.");
        const text = JSON.stringify(manifest);
        deleted = isEmpty(manifest);
        enrollment = restore(files, manifest, state);
        const needsCommit = deleted ? previous !== undefined : !previous || text !== files.read(previous);
        if (needsCommit) {
          committed = `state-${generation}.json`;
          staged.push(temporary);
          files.write(temporary, text);
          files.rename(temporary, committed);
        }
      } catch (error) {
        removeManaged(files, staged);
        throw error;
      }
      cleanup(files, enrollment, names, committed, deleted);
      return enrollment;
    },
  };
}
