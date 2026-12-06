/* HeiTuz retouch core C ABI, version 4.
 * The caller owns every buffer. The core keeps no pointer after a call and allocates nothing across the boundary.
 * f64 arrays need 8-byte alignment, f32 arrays 4-byte alignment, the HtrFaceCrop array and HtrWarpInfo 8. Stateless: calls may run on several threads at once.
 * Version 2 over 1: HtrDetection carries the face crop segmentations (crop_count, crops; the old `reserved` word is crop_count) and
 * HtrWarpInfo.relax_gain is double.
 * Version 3 adds frame quality measurements.
 * Version 4 adds the skin analysis (plan 8.2 S1): htr_build_skin_base with HtrSkinInfo. The JS packet layout (f64 mean RGB +
 * circleRatio + faceWidth + mouthOpen, then three 4*w*h mask planes) is the Nitro caller's own and independent of this ABI.
 * Version 5 adds htr_encode_png (plan 8.2 V4 save encoding): straight RGBA in, the canvas premul to
 * unpremul color roundtrip (alpha.py) and the web save PNG configuration (png 0.18.1) out.
 * The struct sizes below assume 64-bit pointers (wasm32 needs its own layout asserts: follow-up). */
#ifndef HEITUZ_RETOUCH_H
#define HEITUZ_RETOUCH_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define HTR_ABI_VERSION 5u

#define HTR_OK 0
#define HTR_ERR_NULL (-1)        /* a required pointer is NULL */
#define HTR_ERR_SIZE (-2)        /* sizes or counts do not fit (output buffer smaller than the map included) */
#define HTR_ERR_JSON (-3)        /* recipe JSON is malformed or past the length or depth cap */
#define HTR_ERR_UNSUPPORTED (-4) /* a key, lane or v1-excluded field this core does not draw yet */
#define HTR_ERR_LANDMARKS (-5)   /* face points are not 478 or pose points are not 33 */
#define HTR_ERR_ALIGN (-6)       /* a pointer is not aligned for its element type */
#define HTR_ERR_PANIC (-7)       /* internal panic, caught at the boundary */
#define HTR_ERR_GRID_LIMIT (-8)  /* a face weight grid exceeds HTR_MAX_GRID_CELLS or has invalid dimensions */
#define HTR_MAX_GRID_CELLS 1048576u /* per f32 plane, 4 MiB */

#define HTR_KIND_FACE 1u
#define HTR_KIND_POSE 2u
#define HTR_KIND_SEGMENTATION 4u

#define HTR_MAP_WIDTH 256u
#define HTR_MAP_HEIGHT 512u
#define HTR_MAP_FLOATS (HTR_MAP_WIDTH * HTR_MAP_HEIGHT * 2u) /* the output buffer needs at least this many floats */
#define HTR_MAX_FACES 4u
#define HTR_MAX_POSES 4u
#define HTR_FACE_POINTS 478u
#define HTR_POSE_POINTS 33u
#define HTR_MAX_RELAX 4u

typedef struct HtrDetection {
  uint32_t original_w, original_h; /* size after EXIF orientation */
  uint32_t input_w, input_h;
  uint32_t kinds;                  /* HTR_KIND_* bits; a requested kind with no hit has count 0 */
  uint32_t face_count;             /* 0..HTR_MAX_FACES, left to right */
  uint32_t face_points;            /* must be HTR_FACE_POINTS */
  uint32_t pose_count;             /* 0..HTR_MAX_POSES */
  uint32_t pose_points;            /* must be HTR_POSE_POINTS */
  uint32_t mask_w, mask_h;         /* 1..4096 when HTR_KIND_SEGMENTATION is set, else 0 */
  uint32_t crop_count;             /* 0..HTR_MAX_FACES; needs HTR_KIND_FACE and HTR_KIND_SEGMENTATION when not 0 */
  const double *faces;             /* face_count * face_points * 2: x, y */
  const double *poses;             /* pose_count * pose_points * 3: x, y, visibility (NaN = none) */
  const float *mask;               /* 6 * mask_w * mask_h, SEGMENT_CLASSES order, row major; read in place for the call, never copied */
  const struct HtrFaceCrop *crops; /* crop_count entries; ignored when crop_count is 0 */
} HtrDetection;

/* The part of the image around one small face, segmented again. The same record as a .detect.bin crop. */
typedef struct HtrFaceCrop {
  uint32_t face_index;             /* < face_count; when several crops name one face the first is used */
  float left, top, width, height;  /* the rectangle the mask covers, normalized image coordinates */
  uint32_t mask_w, mask_h;         /* 1..4096 */
  uint32_t reserved;               /* must be 0: another value is HTR_ERR_SIZE (the word is kept for a later use) */
  const float *mask;               /* 6 * mask_w * mask_h, SEGMENT_CLASSES order, row major; read in place, never copied */
} HtrFaceCrop;

typedef struct HtrWarpInfo {
  uint32_t has_map;                /* 0: nothing moves, out_map was not written */
  uint32_t width, height;
  float height_scale;
  uint32_t relax_count;            /* faceRelax entries, at most HTR_MAX_RELAX */
  uint32_t relax_face[HTR_MAX_RELAX];
  uint32_t reserved;               /* 0 */
  double relax_gain[HTR_MAX_RELAX]; /* the gain the fold guard kept per eased face: below 1 */
} HtrWarpInfo;

_Static_assert(sizeof(HtrDetection) == 80, "HtrDetection layout");
_Static_assert(sizeof(HtrFaceCrop) == 40, "HtrFaceCrop layout");
_Static_assert(sizeof(HtrWarpInfo) == 72, "HtrWarpInfo layout");

uint32_t htr_abi_version(void);

/* det may be NULL (no detection). out_map gets width * height * 2 floats (HTR_MAP_FLOATS) when has_map is 1.
 * Returns 0 or a negative HTR_ERR_*; on error has_map is 0. HTR_ERR_GRID_LIMIT preserves out_map.
 * For other errors out_map is unspecified.
 * out_info is written only when it is non-NULL and aligned (HTR_ERR_NULL / HTR_ERR_ALIGN leave it untouched). */
int32_t htr_compose_warp(const HtrDetection *det,
                         const uint8_t *recipe_json, size_t recipe_len,
                         float *out_map, size_t out_floats,
                         HtrWarpInfo *out_info);

typedef struct HtrFrameQuality {
  double mean_y;             /* full ROI mean divided by 255 */
  double laplacian_variance; /* four-neighbor population variance in original Y units squared */
} HtrFrameQuality;

_Static_assert(sizeof(HtrFrameQuality) == 16, "HtrFrameQuality layout");

/* Full-range 8-bit Y, one byte per pixel, stride in bytes. y_len must cover
 * (height - 1) * stride + width. Caller maps rotation and mirroring to buffer
 * coordinates before supplying [left,right) x [top,bottom), at least 3x3.
 * Only centers with all four neighbors inside the ROI enter the variance.
 * out must point to writable aligned storage. Errors leave it untouched. */

/* Skin analysis metadata (plan 8.2 S1). mean is the skin RGB mean per channel in [0, 1] (the product's
 * reference tone), circle_ratio is the eye-circle band tone ratio, face_width is the selected face's
 * width in normalized units (0 without a face), mouth_open is 0.0 or 1.0. All f64 so the layout has no
 * padding surprises. The JS packet (f64[6] with the same values, then the mask planes) is built by the
 * Nitro caller from this struct and is independent of the ABI layout. */
typedef struct HtrSkinInfo {
  double mean[3];
  double circle_ratio;
  double face_width;
  double mouth_open;
} HtrSkinInfo;

_Static_assert(sizeof(HtrSkinInfo) == 48, "HtrSkinInfo layout");

int32_t htr_frame_quality(const uint8_t *y, size_t y_len,
                          uint32_t width, uint32_t height, size_t stride,
                          uint32_t left, uint32_t top, uint32_t right, uint32_t bottom,
                          HtrFrameQuality *out);


/* Skin analysis (plan 8.2 S1): the product build_skin_base (skin/pack.rs) over the detection's faces,
 * segmentation and face crops. det may be NULL (no detection: the masks then have no face, so
 * face_width is 0 and the original ratio is never read). small_rgba is small_w * small_h * 4 RGBA
 * bytes of the downscaled photo (the size the TS analysis reads; caller-owned, read in place, no
 * alignment requirement) and small_rgba_bytes must equal small_w * small_h * 4 (HTR_ERR_SIZE
 * otherwise, like every other length here). The original ratio the analysis reads is computed from
 * det's original_w / original_h, so the caller cannot skew the result with a wrong ratio. selected is
 * the selected face index and scope_all is the skin scope ("face" = 0, "all" = 1); both come from the
 * normalized skin recipe on the caller side, so nothing from the recipe is dropped here. The spot
 * brush (the candidate list) is excluded from v1: the product computes it, the boundary does not
 * expose it. out_masks is caller-owned: three consecutive RGBA planes of small_w * small_h * 4 bytes
 * (mask, mask2, mask3). out_info is required; the argument checks (NULL / SIZE / ALIGN) leave it
 * untouched, a detection error leaves the zeroed default, and success writes it last.
 * Returns 0 or a negative HTR_ERR_*; on error out_masks is unspecified. small_rgba, out_masks and
 * out_info must not overlap each other (alias is HTR_ERR_SIZE); small_w * small_h over
 * HTR_MAX_GRID_CELLS is HTR_ERR_SIZE. A crop whose rect is not a finite positive extent (NaN,
 * infinite or non-positive width/height, or a non-finite left/top) is HTR_ERR_SIZE: the crop
 * sampling divides by the extent. */
int32_t htr_build_skin_base(const HtrDetection *det,
                            const uint8_t *small_rgba, size_t small_rgba_bytes,
                            uint32_t small_w, uint32_t small_h,
                            uint32_t selected, uint8_t scope_all,
                            uint8_t *out_masks, size_t out_bytes,
                            HtrSkinInfo *out_info);

/* The save-path PNG accepts at most this many input pixels (the same 4096 side limit as the
 * masks, squared); the C++ caller checks width * height against it before copying the pixels. */
#define HTR_PNG_MAX_PIXELS (4096u * 4096u)

/* Save-path PNG encode (plan 8.2 V4): the exact png 0.18.1 configuration of the web save PNG
 * (Rgba8, deflate level 1, Up filter, 4096-byte IDAT chunks; packSaveV4.mjs 2026-11-27 measurement).
 * rgba is width * height * 4 straight RGBA8 bytes (the shared .rgba8.bin contract), no alignment
 * requirement; the canvas color roundtrip (putImageData premul, then the Skia unpremul restore of
 * alpha.py, which zeroes the RGB of transparent pixels) runs inside before the encoder, exactly like
 * the web pixelsToPngBlob path. rgba_len must equal width * height * 4 (HTR_ERR_SIZE otherwise,
 * like every other length here), width or height 0 is HTR_ERR_SIZE, and width * height over
 * HTR_PNG_MAX_PIXELS is HTR_ERR_SIZE (check it before copying the pixels). written must be nonnull and aligned for size_t.
 * The input, output and written ranges must not overlap (HTR_ERR_SIZE).
 * out NULL is the exact-size query: capacity is ignored, the encoded length goes to *written and
 * nothing is copied. With a buffer, a capacity below the encoding is HTR_ERR_SIZE, leaves out
 * untouched and reports the required length in *written; the argument checks leave *written
 * untouched. A checked call cannot fail to encode; an internal failure surfaces as HTR_ERR_PANIC.
 * Stateless: calls may run on several threads at once. */
int32_t htr_encode_png(const uint8_t *rgba, size_t rgba_len,
                       uint32_t width, uint32_t height,
                       uint8_t *out, size_t capacity, size_t *written);

/* Static NUL-terminated name of a code; do not free. */
const char *htr_error_name(int32_t code);

#ifdef __cplusplus
}
#endif

#endif
