// JPEG pixel decode for the detection source. Uses the SkJpegDecoder inside
// RN Skia's Skia static library (headers from the installed
// @shopify/react-native-skia package, no vendored copies) - the same library
// build the color pass renders with, chosen because the previous ImageIO
// decode drifted from the web pipeline's Chrome decode. Files whose full
// size already fits maxEdge on both sides decode here at full size, no
// resample. Anything larger - and any corrupt file - falls back to the
// caller, which keeps the previous ImageIO thumbnail path. The EXIF
// orientation is applied here (Skia origin handling); Swift renders the
// upright pixels.

#ifndef VISION_JPEG_H
#define VISION_JPEG_H

#define VISION_JPEG_OK 0
/// Not decodable here (not a JPEG, corrupt, or past maxEdge). The caller
/// falls back to the previous ImageIO decode, so behavior never regresses.
#define VISION_JPEG_FAILED 1

// C ABI for the Swift caller.
#ifdef __cplusplus
extern "C" {
#endif

typedef struct VisionJpegImage {
  /// RGBX (last byte unused), width * height * 4 bytes, sRGB. Freed by
  /// vision_jpeg_free.
  unsigned char *rgba;
  int width;
  int height;
} VisionJpegImage;

/// Decodes the JPEG at "path" at full size. Fails when the full size exceeds
/// "maxEdge" on either side, so the buffer stays within maxEdge * maxEdge * 4.
int vision_jpeg_decode(const char *path, int maxEdge, VisionJpegImage *out);

/// Releases the buffers of an image returned by vision_jpeg_decode. Safe to
/// call on a zero-initialized struct.
void vision_jpeg_free(VisionJpegImage *image);

#ifdef __cplusplus
}
#endif

#endif
