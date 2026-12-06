import { AlphaType, ColorType, Skia } from "@shopify/react-native-skia";
import { Directory, File } from "expo-file-system";
import { sha256 } from "js-sha256";
import type { ColorParams } from "../modules/render/color/colorParams";
import { lutImageDims, LUT_SIZE } from "../modules/render/color/lookLut";
import { renderColorPass } from "../modules/render/color/renderColor";
import { inputFile, readImage, writePixels } from "./renderFiles";

export interface ColorRenderCase {
  id: string;
  imagePath: string;
  color: ColorParams;
  filter?: { path: string; sha256: string; strength: number };
}

function readLook(filter: NonNullable<ColorRenderCase["filter"]>) {
  const bytes = inputFile(filter.path).bytesSync();
  const { width, height, bytesPerRow } = lutImageDims();
  if (bytes.length !== height * bytesPerRow || sha256(bytes) !== filter.sha256) {
    throw new Error("룩 색상표가 기준 파일과 다릅니다");
  }
  const data = Skia.Data.fromBytes(bytes);
  try {
    const image = Skia.Image.MakeImage(
      { width, height, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Opaque }, data, bytesPerRow,
    );
    if (!image) throw new Error("룩 색상표를 읽지 못했습니다");
    return image;
  } finally {
    data.dispose();
  }
}

export function drawColorCase(sample: ColorRenderCase, output: Directory) {
  if (!/^[a-zA-Z0-9_-]+$/.test(sample.id)) throw new Error("잘못된 사례 이름");
  const source = readImage(sample.imagePath);
  try {
    const lut = sample.filter ? readLook(sample.filter) : null;
    try {
      const look = { lutMax: lut ? LUT_SIZE - 1 : -1, strength: (sample.filter?.strength ?? 0) / 100 };
      const result = renderColorPass({ source, params: sample.color, look, lut });
      if (!result.pixels) throw new Error(`${sample.id} ${result.error}`);
      writePixels(new File(output, `${sample.id}.render.png`), result.pixels, source.width(), source.height());
    } finally {
      lut?.dispose();
    }
  } finally {
    source.dispose();
  }
}
