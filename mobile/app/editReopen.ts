/**
 * 저장한 보정본을 다시 열 준비: 레시피 사이드카와 원본을 확인하고 planReopen 결정표에 따라 에디터에 넘길 사진을 만든다.
 * expo 파일 시스템과 사진첩 브리지를 쓰므로 node 시험 대상이 아니다. 결정표 자체는 editStore.planReopen이다.
 */
import { Directory, File, Paths } from "expo-file-system";
import { parseEditRecipe, type EditRecipe } from "../../shared/retouch/editRecipe";
import { parseNativeAccess } from "./albumLiveFormat";
import { autoFromRecipe, fromEditRecipe } from "./editRecipe";
import { hashFile } from "./editSave";
import { nameOf, planReopen, recipeFile, type ReopenFacts, type SourceRef } from "./editStore";
import { toImageUri, type EditorPhoto, type WorkItem } from "./firstFlow";
import { iosPhotoLibrary } from "./iosPhotoLibrary";
import { discardPhotoInput } from "./photoInputLifetime";

type Recipe = { recipe: EditRecipe; read: ReturnType<typeof fromEditRecipe> };
type Original = { original: ReopenFacts["original"]; path?: string; sha: ReopenFacts["sha"] };

const edits = () => new Directory(Paths.document, "edits");

function readRecipe(item: WorkItem, source: SourceRef): Recipe | "missing" | "invalid" {
  const file = new File(edits(), recipeFile(nameOf(item.path)));
  try {
    if (!file.exists) return "missing";
    const recipe = parseEditRecipe(JSON.parse(file.textSync()));
    if (recipe.source.sha256 !== source.sha256) return "invalid";
    return { recipe, read: fromEditRecipe(recipe) };
  } catch {
    return "invalid";
  }
}

async function openAsset(assetId: string): Promise<{ path: string } | "denied" | "failed"> {
  try {
    const library = iosPhotoLibrary();
    let access = parseNativeAccess(await library.getAccess());
    if (access === "undetermined") access = parseNativeAccess(await library.requestAccess());
    if (access !== "full" && access !== "limited") return "denied";
    const path = await library.openAsset(assetId);
    return path ? { path } : "failed";
  } catch {
    return "failed";
  }
}

async function obtainOriginal(source: SourceRef): Promise<Original> {
  if (source.kind === "copy") {
    const file = new File(edits(), source.file);
    return file.exists && file.size > 0 ? { original: "ok", path: file.uri, sha: "same" } : { original: "missing", sha: "same" };
  }
  const opened = await openAsset(source.assetId);
  if (typeof opened === "string") return { original: opened, sha: "same" };
  try {
    const same = (await hashFile(new File(toImageUri(opened.path)))) === source.sha256;
    return { original: "ok", path: opened.path, sha: same ? "same" : "changed" };
  } catch {
    discardPhotoInput(opened.path);
    return { original: "failed", sha: "same" };
  }
}

/** 에디터에 넘길 사진. 어디서든 막히면 지금처럼 결과 사진을 새 원본으로 열고 안내만 붙인다. */
export async function reopenPhoto(item: WorkItem): Promise<EditorPhoto> {
  const link = item.edit;
  if (!link) return item;
  const recipe = readRecipe(item, link.source);
  const found = typeof recipe === "string" ? null : await obtainOriginal(link.source);
  const plan = planReopen({
    edit: link, recipe: typeof recipe === "string" ? recipe : "ok",
    original: found?.original ?? "missing", sha: found?.sha ?? "same",
  });
  if (plan.kind === "plain") return item;
  if (plan.kind === "fallback" || typeof recipe === "string" || !found?.path) {
    if (found?.path) discardPhotoInput(found.path);
    return { ...item, notice: plan.kind === "fallback" ? plan.notice : "original" };
  }
  const { edit, loss } = recipe.read;
  let auto: ReturnType<typeof autoFromRecipe>;
  try {
    auto = plan.dropAuto ? null : autoFromRecipe(recipe.recipe);
  } catch (error) {
    discardPhotoInput(found.path);
    throw error;
  }
  return {
    id: item.id, path: found.path, generated: item.generated, watermarked: item.watermarked,
    ...(link.source.kind === "asset" ? { assetId: link.source.assetId } : {}),
    ...(plan.changed ? {} : { source: link.source }),
    fallbackPath: item.path,
    notice: plan.changed ? "changed" : undefined,
    replay: {
      edit, loss, selected: recipe.recipe.selectedFace, packetSha256: recipe.recipe.detection?.packetSha256 ?? null,
      auto,
    },
  };
}
