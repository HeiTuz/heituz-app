import { BlurStyle, Skia, type SkCanvas, type SkImage } from "@shopify/react-native-skia";
import { File } from "expo-file-system";
import { toImageUri } from "./firstFlow";
import { encodePhotoPng, withGenerationMetadata, writeEditPng } from "./photoEngine";
import { BRAND_MARK_PATH, BRAND_MARK_VIEWBOX } from "../../ui/src/lib/brandMarkPath";

export { withPhotoJpeg } from "./photoEngine";

export async function createTrialOutput(path: string, watermarked: boolean): Promise<string> {
  const source = imageFromPath(path);
  let marked = source;
  try {
    if (watermarked) marked = watermarkPhoto(source);
    const bytes = await encodePhotoPng(marked);
    return writeEditPng(withGenerationMetadata(bytes, "png"));
  } finally {
    if (marked !== source) marked.dispose();
    source.dispose();
  }
}

function watermarkPhoto(source: SkImage): SkImage {
  const surface = Skia.Surface.Make(source.width(), source.height());
  if (!surface) throw new Error("워터마크를 그리지 못했어요.");
  try {
    const canvas = surface.getCanvas();
    canvas.drawImage(source, 0, 0);
    paintMark(canvas, source.width(), source.height());
    const image = surface.makeImageSnapshot();
    if (!image) throw new Error("워터마크를 그리지 못했어요.");
    return image;
  } finally {
    surface.dispose();
  }
}

function paintMark(canvas: SkCanvas, width: number, height: number) {
  const mark = Skia.Path.MakeFromSVGString(BRAND_MARK_PATH);
  if (!mark) throw new Error("워터마크를 그리지 못했어요.");
  const size = Math.max(1, Math.round(Math.min(width, height) * 0.07));
  const blur = Math.max(1, size * 0.08);
  const offset = Math.max(1, Math.round(size * 0.04));
  const margin = Math.ceil(blur * 2 + offset);
  const scale = size / BRAND_MARK_VIEWBOX.width;
  const paint = Skia.Paint();
  const shade = Skia.Paint();
  const mask = Skia.MaskFilter.MakeBlur(BlurStyle.Normal, blur, false);
  try {
    shade.setAntiAlias(true);
    shade.setColor(Skia.Color("rgba(0,0,0,0.22)"));
    shade.setMaskFilter(mask);
    paint.setAntiAlias(true);
    paint.setColor(Skia.Color("rgba(255,255,255,0.72)"));
    drawScaled(canvas, mark, shade, width - margin - size + offset, height - margin - size + offset, scale);
    drawScaled(canvas, mark, paint, width - margin - size, height - margin - size, scale);
  } finally {
    paint.dispose();
    shade.dispose();
    mask.dispose();
    mark.dispose();
  }
}

function drawScaled(canvas: SkCanvas, mark: NonNullable<ReturnType<typeof Skia.Path.MakeFromSVGString>>,
  paint: ReturnType<typeof Skia.Paint>, x: number, y: number, scale: number) {
  canvas.save();
  canvas.translate(x, y);
  canvas.scale(scale, scale);
  canvas.drawPath(mark, paint);
  canvas.restore();
}

function imageFromPath(path: string): SkImage {
  const encoded = Skia.Data.fromBytes(new File(toImageUri(path)).bytesSync());
  try {
    const image = Skia.Image.MakeImageFromEncoded(encoded);
    if (!image) throw new Error("사진을 열지 못했어요.");
    return image;
  } finally {
    encoded.dispose();
  }
}
