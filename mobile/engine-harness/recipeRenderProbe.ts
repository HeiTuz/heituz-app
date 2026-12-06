/**
 * mobile/engine-harness/recipeRenderProbe.ts — 레시피 사다리의 모바일 쪽 렌더(설계 1부 D-7).
 * packRecipe.mjs가 고정한 EditRecipe(v1)와 검출 패킷(.detect.bin)을 읽어 앱의 renderPhoto를 그대로 호출한다.
 * 같은 레시피 + 같은 패킷이 데스크톱과 같은 사진이 되는지 보려는 것이라 입력은 파일 그대로다.
 * 이 하니스는 openPhoto(prepareImage, 2048 상한)를 거치지 않는다. 사진은 장변 2048 이하의 작업본 그대로 읽는다.
 *
 * variant "app"은 앱의 실제 순서(피부 -> 워프)이고, "warpThenSkin"은 데스크톱 순서(워프 -> 피부)다.
 * 자동 색은 기기에서 다시 재지 않고 레시피에 굳힌 숫자(autoFromRecipe)로 그린다. 그래서 R4의 차이는 측정이 아니라 색·levels 표와 디코드의 차이다.
 * 파일 계약(output 기준): <variant>/<id>.render.png. 비교는
 *   compareRender.mjs --candidate <복사 폴더>/<variant> --baseline output/retouch-golden/recipe --manifest <recipe-manifest>
 * 처럼 --baseline을 꼭 준다(기본 baseline은 render 사다리라 모든 사례가 baseline missing으로 실패한다).
 */
import { AlphaType, ColorType } from "@shopify/react-native-skia";
import { Directory, File } from "expo-file-system";
import { sha256 } from "js-sha256";
import { parseEditRecipe } from "../../shared/retouch/editRecipe";
import { autoFromRecipe, fromEditRecipe } from "../app/editRecipe";
import { detectionFromPacket, disposePreview, renderPhoto, type OpenPhoto } from "../app/photoEngine";
import { inputFile, readImage, renderRoot, writePixels } from "./renderFiles";

export type RecipeVariant = "app" | "warpThenSkin";

export interface RecipeRenderCase {
  id: string;
  /** renderRoot 기준 사진 상대 경로다. 해시가 레시피의 source.sha256과 같아야 한다. */
  imagePath: string;
  /** renderRoot 기준 검출 패킷 경로다. 검출이 없는 사진(차트)은 null이다. */
  detectionPath: string | null;
  /** renderRoot 기준 EditRecipe JSON 경로다. */
  recipePath: string;
  variant: RecipeVariant;
}

const unreleasedFile = () => new File(renderRoot, "recipe-probe-unused");

function readRecipe(sample: RecipeRenderCase, imageBytes: Uint8Array) {
  const recipe = parseEditRecipe(JSON.parse(inputFile(sample.recipePath).textSync()));
  if (sha256(imageBytes) !== recipe.source.sha256) throw new Error(`사진이 레시피와 달라요 (${sample.id})`);
  const { edit, loss } = fromEditRecipe(recipe);
  if (loss.length > 0) throw new Error(`레시피를 앱이 되살리지 못해요 (${sample.id}): ${loss.map(({ key }) => key).join(", ")}`);
  return { recipe, edit };
}

function readDetection(sample: RecipeRenderCase, packetSha256: string | undefined) {
  if (!!sample.detectionPath !== !!packetSha256) throw new Error(`검출 경로와 레시피의 detection이 어긋나요 (${sample.id})`);
  if (!sample.detectionPath) return null;
  const bytes = inputFile(sample.detectionPath).bytesSync();
  if (sha256(bytes) !== packetSha256) throw new Error(`검출 패킷이 레시피와 달라요 (${sample.id})`);
  return detectionFromPacket(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
}

export async function drawRecipeCase(sample: RecipeRenderCase, output: Directory) {
  if (!/^[a-zA-Z0-9_-]+$/.test(sample.id)) throw new Error("잘못된 사례 이름");
  const { recipe, edit } = readRecipe(sample, inputFile(sample.imagePath).bytesSync());
  const source = readImage(sample.imagePath);
  const [width, height] = [source.width(), source.height()];
  const photo: OpenPhoto = {
    source, dimensions: { originalWidth: width, originalHeight: height, width, height },
    file: unreleasedFile(), originalPath: sample.imagePath, generated: false,
  };
  try {
    const detection = readDetection(sample, recipe.detection?.packetSha256);
    const started = performance.now();
    const image = await renderPhoto(photo, edit, recipe.selectedFace, detection, Infinity, {
      skinAfterWarp: sample.variant === "warpThenSkin", frozenAuto: autoFromRecipe(recipe) ?? undefined,
    });
    try {
      const [w, h] = [image.width(), image.height()];
      const pixels = image.readPixels(0, 0, { width: w, height: h, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Unpremul });
      if (!(pixels instanceof Uint8Array)) throw new Error("렌더 결과를 읽지 못했습니다");
      const dir = new Directory(output, sample.variant);
      dir.create({ idempotent: true });
      writePixels(new File(dir, `${sample.id}.render.png`), pixels, w, h);
      console.log("[recipe-render]", JSON.stringify({ id: sample.id, variant: sample.variant, width: w, height: h, elapsed: performance.now() - started }));
    } finally {
      disposePreview(photo, { kind: "image", image });
    }
  } finally {
    source.dispose();
  }
}
