import { AlphaType, ColorType, ImageFormat, Skia, type SkImage } from "@shopify/react-native-skia";
import { Directory, File, Paths } from "expo-file-system";

// 같은 원본을 읽도록 시뮬레이터 준비 단계에서 기준 자료를 이 폴더에 복사한다.
export const renderRoot = new Directory(Paths.cache, "retouch-render");

export function inputFile(relative: string): File {
  if (relative.split("/").some(part => !part || part === "." || part === "..") || relative.includes(":")) {
    throw new Error("잘못된 렌더 입력 경로");
  }
  return new File(renderRoot, relative);
}

// JPEG를 측정할 때 읽은 RGB와 같은 값으로 그린다. GPU의 YUV 변환은 색이 달라진다.
function jpegRgb(image: SkImage): SkImage {
  const info = { width: image.width(), height: image.height(), colorType: ColorType.RGBA_8888, alphaType: AlphaType.Opaque };
  const pixels = image.readPixels(0, 0, info);
  if (!(pixels instanceof Uint8Array)) throw new Error("JPEG 화소를 읽지 못했습니다");
  const data = Skia.Data.fromBytes(pixels);
  try {
    const rgb = Skia.Image.MakeImage(info, data, info.width * 4);
    if (!rgb) throw new Error("JPEG 화소로 렌더 입력을 만들지 못했습니다");
    return rgb;
  } finally {
    data.dispose();
  }
}

export function readImage(relative: string): SkImage {
  const bytes = inputFile(relative).bytesSync();
  const encoded = Skia.Data.fromBytes(bytes);
  try {
    const image = Skia.Image.MakeImageFromEncoded(encoded);
    if (!image) throw new Error(`사진을 읽지 못했습니다 (${relative})`);
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return image;
    try {
      return jpegRgb(image);
    } finally {
      image.dispose();
    }
  } finally {
    encoded.dispose();
  }
}

export function writePixels(file: File, pixels: Uint8Array, width: number, height: number) {
  if (pixels.byteLength !== width * height * 4) throw new Error("출력 크기가 화소 수와 다릅니다");
  const data = Skia.Data.fromBytes(pixels);
  try {
    const info = { width, height, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Unpremul };
    const image = Skia.Image.MakeImage(info, data, width * 4);
    if (!image) throw new Error("렌더 결과를 이미지로 변환하지 못했습니다");
    try {
      file.writeSync(image.encodeToBytes(ImageFormat.PNG));
    } finally {
      image.dispose();
    }
  } finally {
    data.dispose();
  }
}
