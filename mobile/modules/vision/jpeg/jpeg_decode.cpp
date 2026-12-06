#include "VisionJpeg.h"

#include "include/codec/SkCodec.h"
#include "include/codec/SkEncodedOrigin.h"
#include "include/codec/SkJpegDecoder.h"
#include "include/codec/SkPixmapUtils.h"
#include "include/core/SkColorSpace.h"
#include "include/core/SkData.h"
#include "include/core/SkImageInfo.h"
#include "include/core/SkPixmap.h"

#include <cstdlib>
#include <memory>

/// Decodes the codec's full-size pixels into a malloc'd RGBA buffer. Returns
/// false with "image" freed when the scanline decode or allocation fails.
static bool decode_full_rgba(SkCodec *codec, const SkISize &dims, VisionJpegImage *image) {
  // sRGB destination: the codec converts the file's ICC profile with skcms
  // (the color-management library Chrome also uses).
  SkImageInfo info = SkImageInfo::Make(dims.width(), dims.height(), kRGBA_8888_SkColorType,
                                       kOpaque_SkAlphaType, SkColorSpace::MakeSRGB());
  size_t rowBytes = (size_t)dims.width() * 4;
  image->rgba = (unsigned char *)malloc(rowBytes * (size_t)dims.height());
  if (!image->rgba) return false;
  // JPEG decodes top-down, so the scanline order fills the buffer directly.
  if (codec->startScanlineDecode(info) != SkCodec::kSuccess ||
      codec->getScanlines(image->rgba, dims.height(), rowBytes) != dims.height()) {
    vision_jpeg_free(image);
    return false;
  }
  image->width = dims.width();
  image->height = dims.height();
  return true;
}

/// Applies the EXIF orientation with Skia's own origin handling so the Swift
/// pipeline receives an upright image. Orientations 5-8 swap the size.
static bool orient_rgba(VisionJpegImage *image, SkEncodedOrigin origin) {
  if (origin == kTopLeft_SkEncodedOrigin) return true;
  bool swapped = origin >= kLeftTop_SkEncodedOrigin;
  SkImageInfo srcInfo = SkImageInfo::Make(image->width, image->height, kRGBA_8888_SkColorType,
                                          kOpaque_SkAlphaType, SkColorSpace::MakeSRGB());
  SkImageInfo dstInfo = swapped ? SkPixmapUtils::SwapWidthHeight(srcInfo) : srcInfo;
  size_t dstRowBytes = (size_t)dstInfo.width() * 4;
  unsigned char *oriented = (unsigned char *)malloc(dstRowBytes * (size_t)dstInfo.height());
  if (!oriented) return false;
  bool ok = SkPixmapUtils::Orient(
      SkPixmap(dstInfo, oriented, dstRowBytes),
      SkPixmap(srcInfo, image->rgba, (size_t)image->width * 4), origin);
  if (!ok) {
    free(oriented);
    return false;
  }
  vision_jpeg_free(image);
  image->rgba = oriented;
  image->width = dstInfo.width();
  image->height = dstInfo.height();
  return true;
}

int vision_jpeg_decode(const char *path, int maxEdge, VisionJpegImage *out) {
  *out = VisionJpegImage{};
  if (maxEdge <= 0) return VISION_JPEG_FAILED;
  sk_sp<SkData> data = SkData::MakeFromFileName(path);
  if (!data) return VISION_JPEG_FAILED;
  SkCodec::Result result = SkCodec::kInvalidInput;
  std::unique_ptr<SkCodec> codec = SkJpegDecoder::Decode(std::move(data), &result);
  if (!codec || result != SkCodec::kSuccess) return VISION_JPEG_FAILED;

  // Only full-size-fitting files decode here; larger ones fall back to the
  // ImageIO thumbnail path, so the buffer is capped at maxEdge^2 pixels.
  SkISize dims = codec->dimensions();
  if (dims.width() > maxEdge || dims.height() > maxEdge || dims.width() < 1 || dims.height() < 1) {
    return VISION_JPEG_FAILED;
  }

  VisionJpegImage image;
  if (!decode_full_rgba(codec.get(), dims, &image) ||
      !orient_rgba(&image, codec->getOrigin())) {
    vision_jpeg_free(&image);
    return VISION_JPEG_FAILED;
  }
  *out = image;
  return VISION_JPEG_OK;
}

void vision_jpeg_free(VisionJpegImage *image) {
  free(image->rgba);
  image->rgba = NULL;
  image->width = 0;
  image->height = 0;
}
