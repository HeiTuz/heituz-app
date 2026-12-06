import { AlphaType, ColorType, type SkImage } from "@shopify/react-native-skia";
import { Directory, File } from "expo-file-system";
import { renderSkinPass } from "../modules/render/skin/renderSkin";
import { skinStageFromRecipe } from "../modules/render/skin/skinRecipe";
import type { SkinPackInput } from "../modules/render/skin/skinPack";
import { prepareSkinPack } from "../modules/render/skinInput";
import { texturePackFromDetection } from "../modules/render/skinTextureInput";
import { inputFile, readImage, writePixels } from "./renderFiles";

export interface SkinRenderCase {
  id: string;
  imagePath: string;
  detectionPath: string;
  selected: number;
  scope: "face" | "all";
  adjustment: Record<string, number>;
}

// 연속한 조절값은 같은 분석을 재사용한다. 얼굴이나 적용 범위를 바꾸면 다시 만든다.
let previous: { key: string; pack: SkinPackInput } | undefined;

async function skinPack(sample: SkinRenderCase, source: SkImage, texture: boolean) {
  const key = JSON.stringify([sample.imagePath, sample.detectionPath, sample.selected, sample.scope]);
  if (previous?.key !== key) {
    const bytes = inputFile(sample.detectionPath).bytesSync();
    previous = { key, pack: await prepareSkinPack(source, bytes, sample.selected, sample.scope) };
  }
  if (texture && previous.pack.texture === undefined) {
    const bytes = inputFile(sample.detectionPath).bytesSync();
    previous.pack = { ...previous.pack, texture: await texturePackFromDetection(bytes, sample.selected, sample.scope) };
  }
  return previous.pack;
}

export async function drawSkinCase(sample: SkinRenderCase, output: Directory) {
  console.log("[skin-render-start]", sample.id);
  const source = readImage(sample.imagePath);
  try {
    const { stage, unsupported } = skinStageFromRecipe(sample.adjustment);
    if (unsupported.length) throw new Error("지원 범위 밖의 피부 조절값 " + unsupported[0].key);
    const pack = await skinPack(sample, source, stage.texture !== 0);
    const result = renderSkinPass({ source, pack, adjustment: stage });
    if (result.error) throw new Error(sample.id + " " + result.error);
    const width = source.width(), height = source.height();
    const pixels = result.pixels ?? source.readPixels(0, 0,
      { width, height, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Unpremul });
    if (!(pixels instanceof Uint8Array)) throw new Error("피부 보정 결과를 읽지 못했습니다");
    writePixels(new File(output, sample.id + ".render.png"), pixels, width, height);
    console.log("[skin-render-saved]", sample.id);
  } finally {
    source.dispose();
  }
}
