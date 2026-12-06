/**
 * 보정본 저장 때 원본 링크와 레시피 사이드카를 남긴다(expo 파일 시스템을 쓰므로 node 시험 대상이 아니다).
 * 순수 규칙(출처 결정, 복사 순서, 이름 모양)은 editStore.ts에 있다.
 * 실패해도 결과 저장을 막지 않는다: 링크 없이 지금처럼 저장된다.
 */
import { Directory, File, Paths } from "expo-file-system";
import { MEDIAPIPE_FACE_VERSION } from "../../shared/retouchBake";
import type { EditRecipe } from "../../shared/retouch/editRecipe";
import type { EditValues } from "./editModel";
import { toEditRecipe } from "./editRecipe";
import { nameOf, needsCopy, placeOriginal, recipeFile, sourceFor, type EditLink, type OriginalPort } from "./editStore";
import { toImageUri, type EditorPhoto } from "./firstFlow";
import { measure, type Detection, type OpenPhoto } from "./photoEngine";

// 앱이 쓰는 MediaPipe 얼굴 격자의 이름. 레시피 시험과 같은 값이다(앱 안에서 따로 확인한 값은 아니다).
const FACE_TOPOLOGY = "mediapipe-478";

/** 원본 파일 바이트의 sha256. 네이티브가 파일을 읽어 해시하므로 JS 스레드를 막지 않는다. */
export async function hashFile(file: File): Promise<string> {
  if (file.size <= 0) throw new Error("빈 원본이에요");
  return file.digest("SHA-256");
}

function filePort(dir: Directory, original: File): OriginalPort {
  const at = (name: string) => new File(dir, name);
  return {
    sourceSize: () => original.size,
    sizeOf: (name) => { const file = at(name); return file.exists ? file.size : null; },
    copyTo: (temp) => original.copySync(at(temp)),
    move: (temp, name) => at(temp).moveSync(at(name)),
    remove: (name) => { const file = at(name); if (file.exists) file.delete(); },
  };
}

/**
 * 검출 패킷(수 MB)의 sha256. 설치된 네이티브 해시는 파일만 받아서 캐시 폴더에 잠깐 써 두고 바로 지운다.
 * 메모리 안의 해시는 JS로 돌릴 수밖에 없고 그러면 JS 스레드가 수백 ms 멈춘다.
 */
export async function packetHash(detection: Detection): Promise<string> {
  const temp = new File(Paths.cache, `packet-${Date.now()}-${Math.random().toString(36).slice(2, 10)}.bin`);
  try {
    await temp.write(detection.packet);
    return await temp.digest("SHA-256");
  } finally {
    try { if (temp.exists) temp.delete(); } catch { /* 캐시라 남아도 OS가 치운다 */ }
  }
}

async function describeDetection(detection: Detection | null): Promise<EditRecipe["detection"]> {
  if (!detection) return null;
  return { backend: "mediapipe", version: MEDIAPIPE_FACE_VERSION, topology: FACE_TOPOLOGY, packetSha256: await packetHash(detection) };
}

export type SavedEdit = {
  photo: EditorPhoto; opened: OpenPhoto; detection: Detection | null;
  edit: EditValues; selected: number; resultPath: string;
};

async function writeLink({ photo, opened, detection, edit, selected, resultPath }: SavedEdit): Promise<EditLink> {
  const dir = new Directory(Paths.document, "edits");
  const original = new File(toImageUri(opened.originalPath));
  // sourceFor는 이미 연결된 원본(photo.source)이 아니면 해시를 한 번만 부른다. 그 경우에만 미리 구한다.
  const hashed = photo.source ? "" : await hashFile(original);
  const source = sourceFor(photo, () => hashed);
  if (needsCopy(source)) {
    new Directory(dir, "originals").create({ idempotent: true, intermediates: true });
    const temp = `originals/.tmp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    placeOriginal(filePort(dir, original), source.file, temp);
  }
  const { originalWidth, originalHeight, width, height } = opened.dimensions;
  const recipe = toEditRecipe(edit, {
    source: { sha256: source.sha256, width: originalWidth, height: originalHeight, workingLongEdge: Math.max(width, height) },
    detection: await describeDetection(detection),
    selectedFace: selected,
    auto: edit.auto ? measure(opened, edit.auto) : null,
  });
  new File(dir, recipeFile(nameOf(resultPath))).writeSync(JSON.stringify(recipe));
  return { source };
}

/** 링크와 사이드카를 남기고 링크를 돌려준다. 어디서든 실패하면 부분 사이드카를 지우고 undefined를 돌려준다. */
export async function saveEditLink(saved: SavedEdit): Promise<EditLink | undefined> {
  try {
    return await writeLink(saved);
  } catch (error) {
    console.warn("편집 링크를 남기지 못했어요", error);
    try {
      const sidecar = new File(Paths.document, "edits", recipeFile(nameOf(saved.resultPath)));
      if (sidecar.exists) sidecar.delete();
    } catch { /* 이미 없다 */ }
    return undefined;
  }
}
