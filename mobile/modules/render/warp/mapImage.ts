/**
 * 인코딩된 W 맵 평면(mapEncode.ts)을 Skia 이미지로 올린다. 모든 평면은
 * 불투명(Opaque)이라 premul 변환이 개입할 수 없고, 색 공간 태그가 없어 표본화도
 * 원시 값으로 지난다.
 */
import {
  AlphaType,
  ColorType,
  Skia,
  type SkImage,
} from "@shopify/react-native-skia";
import { encodeMapF32Planes } from "./mapEncode";
import type { WarpMap } from "./sourceUv";

function makePlane(bytes: Uint8Array, width: number, height: number): SkImage | null {
  const info = {
    width,
    height,
    colorType: ColorType.RGBA_8888,
    alphaType: AlphaType.Opaque,
  };
  const data = Skia.Data.fromBytes(bytes);
  const image = Skia.Image.MakeImage(info, data, width * 4);
  // 이미지가 데이터를 참조(또는 복사)하므로 JS 쪽 참조는 바로 해제한다.
  data.dispose();
  return image;
}

function makeAll(planes: Uint8Array[], width: number, height: number): SkImage[] | null {
  const images: SkImage[] = [];
  for (const bytes of planes) {
    const image = makePlane(bytes, width, height);
    if (!image) {
      for (const made of images) made.dispose();
      return null;
    }
    images.push(image);
  }
  return images;
}

/** f32 비트 수송 3평면. [p0, p1, p2]. */
export function mapToImagesF32(map: WarpMap): SkImage[] | null {
  return makeAll(encodeMapF32Planes(map), map.width, map.height);
}
