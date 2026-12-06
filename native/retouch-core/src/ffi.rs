//! C ABI of the core (plan 7.2-7.4). The caller owns every buffer; nothing here keeps a pointer or allocates across the
//! boundary. Each entry is wrapped in `catch_unwind` so a panic never crosses the boundary (-7). Input validation lives
//! here only; the Rust code behind it trusts the checked types. Do not set `panic = "abort"` for this crate: it would turn -7 into an abort.

use std::ffi::{c_char, CStr};
use std::panic::{catch_unwind, AssertUnwindSafe};

use crate::compose::{compose_recipe_json, WarpMap, MAP_HEIGHT, MAP_WIDTH};
pub use crate::detection::SEGMENT_CLASS_COUNT;
use crate::detection::{mask_len, Detection, FaceCrop, Point, Segmentation};

/// Version 3 adds frame quality measurements; version 4 adds the skin analysis (skin_ffi); version 5
/// adds the save-path PNG encoder (htr_encode_png).
pub const HTR_ABI_VERSION: u32 = 5;

pub const HTR_OK: i32 = 0;
pub const HTR_ERR_NULL: i32 = -1;
pub const HTR_ERR_SIZE: i32 = -2;
pub const HTR_ERR_JSON: i32 = -3;
pub const HTR_ERR_UNSUPPORTED: i32 = -4;
pub const HTR_ERR_LANDMARKS: i32 = -5;
pub const HTR_ERR_ALIGN: i32 = -6;
pub const HTR_ERR_PANIC: i32 = -7;
pub const HTR_ERR_GRID_LIMIT: i32 = -8;

pub const KIND_FACE: u32 = 1;
pub const KIND_POSE: u32 = 2;
pub const KIND_SEGMENTATION: u32 = 4;
pub const MAX_FACES: u32 = 4;
pub const MAX_POSES: u32 = 4;
pub const FACE_POINTS: u32 = 478;
pub const POSE_POINTS: u32 = 33;
pub const MAX_MASK_SIDE: u32 = 4096;
/// The save-path PNG input cap: the same 4096 side limit as the masks, squared.
pub const MAX_PNG_PIXELS: u32 = 4096 * 4096;
pub const MAX_RELAX: usize = 4;

/// Detection input (plan 7.1). `faces` is `face_count * face_points * 2` f64 (x, y), `poses` is `pose_count * pose_points * 3`
/// f64 (x, y, visibility; NaN for none), `mask` is 6 * mask_w * mask_h f32, borrowed for the call (never copied). `crops` is
/// `crop_count` (at most `MAX_FACES`) face crop segmentations, which need the face and segmentation bits; `crop_count` 0 ignores `crops`.
/// 64-bit targets only: the sizes in the header are those of 8-byte pointers (wasm32 gets its own layout checks later).
#[repr(C)]
pub struct HtrDetection {
    pub original_w: u32,
    pub original_h: u32,
    pub input_w: u32,
    pub input_h: u32,
    pub kinds: u32,
    pub face_count: u32,
    pub face_points: u32,
    pub pose_count: u32,
    pub pose_points: u32,
    pub mask_w: u32,
    pub mask_h: u32,
    pub crop_count: u32,
    pub faces: *const f64,
    pub poses: *const f64,
    pub mask: *const f32,
    pub crops: *const HtrFaceCrop,
}

/// One face crop segmentation: `mask` is 6 * mask_w * mask_h f32 in `SEGMENT_CLASSES` order that covers the normalized rectangle
/// (`left`, `top`, `width`, `height`) of the image. The layout of a `.detect.bin` crop record (scripts/retouch-golden/packDetect.mjs).
#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct HtrFaceCrop {
    pub face_index: u32,
    pub left: f32,
    pub top: f32,
    pub width: f32,
    pub height: f32,
    pub mask_w: u32,
    pub mask_h: u32,
    pub reserved: u32,
    pub mask: *const f32,
}

#[repr(C)]
#[derive(Debug, Default, Clone, Copy, PartialEq)]
pub struct HtrWarpInfo {
    pub has_map: u32,
    pub width: u32,
    pub height: u32,
    pub height_scale: f32,
    pub relax_count: u32,
    pub relax_face: [u32; MAX_RELAX],
    pub reserved: u32,
    /// The fold-relaxation gains stay f64: the `1 - k * 0.05` order of the repeated subtraction would hide in an f32.
    pub relax_gain: [f64; MAX_RELAX],
}

/// The info of a drawn map: its size and scale and the faces the fold guard eased (at most `MAX_RELAX`, which is `MAX_FACES`).
pub fn warp_info(map: &WarpMap) -> HtrWarpInfo {
    let mut info = HtrWarpInfo { has_map: 1, width: map.width as u32, height: map.height as u32, height_scale: map.height_scale, ..HtrWarpInfo::default() };
    // a face is eased only where the detection has it, and a detection has at most MAX_FACES (check_detection)
    debug_assert!(map.face_relax.len() <= MAX_RELAX);
    for (slot, (face, gain)) in map.face_relax.iter().take(MAX_RELAX).enumerate() {
        info.relax_face[slot] = *face;
        info.relax_gain[slot] = *gain;
        info.relax_count += 1;
    }
    info
}

fn aligned<T>(ptr: *const T) -> bool {
    ptr as usize % std::mem::align_of::<T>() == 0
}

/// A buffer the caller must supply: null, then alignment (plan 7.4).
fn check_pointer<T>(ptr: *const T) -> Result<(), i32> {
    if ptr.is_null() {
        return Err(HTR_ERR_NULL);
    }
    if !aligned(ptr) {
        return Err(HTR_ERR_ALIGN);
    }
    Ok(())
}

/// One array of a detection: counts first, then the pointer (plan 7.4).
fn check_array<T>(ptr: *const T, count: u32, points: u32, expected_points: u32) -> Result<(), i32> {
    if count == 0 {
        return Ok(());
    }
    if points != expected_points {
        return Err(HTR_ERR_LANDMARKS);
    }
    check_pointer(ptr)
}

/// Validates `det` and returns the f32 count of its mask (0 without segmentation), which `read_detection` then trusts.
/// Shared with the skin boundary (skin_ffi), which reads the same detection contract.
pub(crate) fn check_detection(det: &HtrDetection) -> Result<usize, i32> {
    let sizes = [det.original_w, det.original_h, det.input_w, det.input_h];
    let kinds = det.kinds;
    let bad_size = kinds & !(KIND_FACE | KIND_POSE | KIND_SEGMENTATION) != 0
        || sizes.contains(&0)
        || det.face_count > MAX_FACES
        || det.pose_count > MAX_POSES
        || (kinds & KIND_FACE == 0 && det.face_count != 0)
        || (kinds & KIND_POSE == 0 && det.pose_count != 0)
        || (kinds & KIND_SEGMENTATION == 0 && (det.mask_w | det.mask_h) != 0)
        || (kinds & KIND_SEGMENTATION != 0 && (det.mask_w == 0 || det.mask_h == 0 || det.mask_w > MAX_MASK_SIDE || det.mask_h > MAX_MASK_SIDE))
        || det.crop_count > MAX_FACES
        || (det.crop_count != 0 && kinds & (KIND_FACE | KIND_SEGMENTATION) != (KIND_FACE | KIND_SEGMENTATION));
    if bad_size {
        return Err(HTR_ERR_SIZE);
    }
    check_array(det.faces, det.face_count, det.face_points, FACE_POINTS)?;
    check_array(det.poses, det.pose_count, det.pose_points, POSE_POINTS)?;
    if kinds & KIND_SEGMENTATION == 0 {
        return Ok(0);
    }
    // `None` (the product overflows) is a size error, never "no mask"
    let len = mask_len(det.mask_w as usize, det.mask_h as usize).ok_or(HTR_ERR_SIZE)?;
    check_pointer(det.mask)?;
    check_crops(det)?;
    Ok(len)
}

/// The crop array and each crop's mask, before anything is read through them: the array pointer (null, then alignment) is checked
/// before the structs are read, then per crop the face index, the mask sides, `reserved` (0 for now, so a later use of the word cannot be
/// mistaken for today's layout), the mask length and the mask pointer.
fn check_crops(det: &HtrDetection) -> Result<(), i32> {
    if det.crop_count == 0 {
        return Ok(());
    }
    check_pointer(det.crops)?;
    // SAFETY: `crop_count` is at most MAX_FACES and `crops` is non-null and aligned; the caller states that many structs.
    let crops = unsafe { std::slice::from_raw_parts(det.crops, det.crop_count as usize) };
    for crop in crops {
        let bad_size = crop.face_index >= det.face_count
            || crop.reserved != 0
            || crop.mask_w == 0 || crop.mask_h == 0 || crop.mask_w > MAX_MASK_SIDE || crop.mask_h > MAX_MASK_SIDE;
        if bad_size {
            return Err(HTR_ERR_SIZE);
        }
        mask_len(crop.mask_w as usize, crop.mask_h as usize).ok_or(HTR_ERR_SIZE)?;
        check_pointer(crop.mask)?;
    }
    Ok(())
}

/// The checked detection as the core reads it. NaN visibility is TypeScript's `undefined`.
///
/// # Safety
/// `det` passed `check_detection`, which returned `mask_floats`, so `faces` holds `face_count * FACE_POINTS * 2` f64 when `face_count > 0`, `poses` holds
/// `pose_count * POSE_POINTS * 3` f64 when `pose_count > 0`, `mask` holds `6 * mask_w * mask_h` f32 when segmentation is
/// requested (`mask_floats` is that count), and every crop of `crops` holds `6 * mask_w * mask_h` f32 at its own size. The result
/// borrows the masks from the caller's buffers, which must outlive it (one call: nothing is kept).
pub(crate) unsafe fn read_detection(det: &HtrDetection, mask_floats: usize) -> Detection<'_> {
    let count = (det.pose_count * POSE_POINTS) as usize;
    let values = if count == 0 { &[][..] } else { std::slice::from_raw_parts(det.poses, count * 3) };
    let poses = values
        .chunks_exact(POSE_POINTS as usize * 3)
        .map(|pose| {
            pose.chunks_exact(3)
                .map(|p| Point { x: p[0], y: p[1], visibility: if p[2].is_nan() { None } else { Some(p[2]) } })
                .collect()
        })
        .collect();
    let face_values = if det.face_count == 0 { &[][..] } else { std::slice::from_raw_parts(det.faces, (det.face_count * FACE_POINTS) as usize * 2) };
    let faces = face_values
        .chunks_exact(FACE_POINTS as usize * 2)
        .map(|face| face.chunks_exact(2).map(|p| [p[0], p[1]]).collect())
        .collect();
    let segmentation = if det.kinds & KIND_SEGMENTATION == 0 {
        None
    } else {
        let (width, height) = (det.mask_w as usize, det.mask_h as usize);
        let planes = std::slice::from_raw_parts(det.mask, mask_floats);
        Segmentation::new(width, height, planes)
    };
    Detection { original_w: det.original_w, original_h: det.original_h, faces, poses, segmentation, face_crops: read_crops(det) }
}

/// The checked crops, borrowing their masks.
///
/// # Safety
/// `det` passed `check_crops`: `crops` holds `crop_count` structs and each mask 6 * mask_w * mask_h f32.
unsafe fn read_crops(det: &HtrDetection) -> Vec<FaceCrop<'_>> {
    if det.crop_count == 0 {
        return Vec::new();
    }
    std::slice::from_raw_parts(det.crops, det.crop_count as usize)
        .iter()
        .map(|crop| {
            let (width, height) = (crop.mask_w as usize, crop.mask_h as usize);
            let planes = std::slice::from_raw_parts(crop.mask, mask_len(width, height).expect("crop mask length was checked"));
            let masks = Segmentation::new(width, height, planes).expect("crop mask length was checked");
            FaceCrop { face_index: crop.face_index, left: crop.left, top: crop.top, width: crop.width, height: crop.height, masks }
        })
        .collect()
}

/// Runs `f` so that a panic becomes -7. The default panic hook still prints to stderr.
pub fn guard(f: impl FnOnce() -> i32) -> i32 {
    catch_unwind(AssertUnwindSafe(f)).unwrap_or(HTR_ERR_PANIC)
}

#[no_mangle]
pub extern "C" fn htr_abi_version() -> u32 {
    HTR_ABI_VERSION
}

/// # Safety
/// `det` is NULL or points at a valid `HtrDetection` whose arrays hold the counts it states; `recipe_json` points at
/// `recipe_len` readable bytes; `out_map` at `out_floats` writable f32; `out_info` at one writable `HtrWarpInfo`.
#[no_mangle]
pub unsafe extern "C" fn htr_compose_warp(
    det: *const HtrDetection,
    recipe_json: *const u8,
    recipe_len: usize,
    out_map: *mut f32,
    out_floats: usize,
    out_info: *mut HtrWarpInfo,
) -> i32 {
    guard(|| {
        if out_info.is_null() {
            return HTR_ERR_NULL;
        }
        if !aligned(out_info) {
            return HTR_ERR_ALIGN;
        }
        out_info.write(HtrWarpInfo::default());
        if recipe_json.is_null() || out_map.is_null() {
            return HTR_ERR_NULL;
        }
        if !aligned(out_map) || !aligned(det) {
            return HTR_ERR_ALIGN;
        }
        let cells = MAP_WIDTH * MAP_HEIGHT * 2;
        if out_floats < cells {
            return HTR_ERR_SIZE;
        }
        let detection = match det.as_ref() {
            None => None,
            Some(det) => match check_detection(det) {
                Err(code) => return code,
                Ok(mask_floats) => Some(read_detection(det, mask_floats)),
            },
        };
        match compose_recipe_json(std::slice::from_raw_parts(recipe_json, recipe_len), detection.as_ref()) {
            Err(error) => error.code(),
            Ok(None) => HTR_OK,
            Ok(Some(map)) => {
                debug_assert_eq!(map.data.len(), cells);
                std::slice::from_raw_parts_mut(out_map, cells).copy_from_slice(&map.data);
                out_info.write(warp_info(&map));
                HTR_OK
            }
        }
    })
}

/// The save-path PNG entry (plan 8.2 V4): `rgba` (`width * height * 4` straight RGBA8 bytes under the
/// shared .rgba8.bin contract, no alignment requirement) encodes as the web save PNG (module png):
/// the canvas color roundtrip (premul -> unpremul restore, alpha.py) then the identified encoder
/// configuration. `written` is required; the size checks stay at the boundary (module png expects
/// checked sizes). `out` NULL is the exact-size query:
/// width * height over MAX_PNG_PIXELS is HTR_ERR_SIZE; the caller checks the pixel count against it
/// before copying the pixels.
/// `capacity` is ignored, the encoded length goes to `*written`, nothing is copied. With a buffer,
/// a capacity below the encoding is HTR_ERR_SIZE, leaves `out` untouched and reports the required
/// length in `*written`; argument errors leave `*written` untouched. A checked call cannot fail to
/// encode; an internal failure surfaces as HTR_ERR_PANIC through the guard.
///
/// # Safety
/// `rgba` points at `rgba_len` readable bytes; `written` at one writable usize; `out` is NULL or at
/// `capacity` writable bytes.
#[no_mangle]
pub unsafe extern "C" fn htr_encode_png(
    rgba: *const u8,
    rgba_len: usize,
    width: u32,
    height: u32,
    out: *mut u8,
    capacity: usize,
    written: *mut usize,
) -> i32 {
    guard(|| {
        if written.is_null() || rgba.is_null() {
            return HTR_ERR_NULL;
        }
        if !aligned(written) {
            return HTR_ERR_ALIGN;
        }
        let size_ptr = written.cast::<u8>();
        let size_len = std::mem::size_of::<usize>();
        let overlaps = crate::skin_ffi::overlaps;
        if overlaps(rgba, rgba_len, size_ptr, size_len)
            || (!out.is_null() && capacity > 0 &&
                (overlaps(out, capacity, rgba, rgba_len) || overlaps(out, capacity, size_ptr, size_len)))
        {
            return HTR_ERR_SIZE;
        }
        if width == 0 || height == 0 {
            return HTR_ERR_SIZE;
        }
        if width as u64 * height as u64 > u64::from(MAX_PNG_PIXELS) {
            return HTR_ERR_SIZE;
        }
        let expected = (width as usize)
            .checked_mul(height as usize)
            .and_then(|pixels| pixels.checked_mul(4));
        if expected != Some(rgba_len) {
            return HTR_ERR_SIZE;
        }
        let encoded = crate::png::encode_web_save_png(std::slice::from_raw_parts(rgba, rgba_len), width, height);
        if out.is_null() {
            written.write(encoded.len());
            return HTR_OK;
        }
        if capacity < encoded.len() {
            written.write(encoded.len());
            return HTR_ERR_SIZE;
        }
        std::slice::from_raw_parts_mut(out, encoded.len()).copy_from_slice(&encoded);
        written.write(encoded.len());
        HTR_OK
    })
}

/// Static NUL-terminated name of an error code; never freed. Unknown codes give "unknown".
#[no_mangle]
pub extern "C" fn htr_error_name(code: i32) -> *const c_char {
    let name: &'static CStr = match code {
        HTR_OK => c"ok",
        HTR_ERR_NULL => c"null_argument",
        HTR_ERR_SIZE => c"size_mismatch",
        HTR_ERR_JSON => c"json_error",
        HTR_ERR_UNSUPPORTED => c"unsupported",
        HTR_ERR_LANDMARKS => c"landmark_count",
        HTR_ERR_ALIGN => c"misaligned",
        HTR_ERR_PANIC => c"internal_panic",
        HTR_ERR_GRID_LIMIT => c"grid_limit",
        _ => c"unknown",
    };
    name.as_ptr()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn crop(face_index: u32, mask: &[f32], side: u32) -> HtrFaceCrop {
        HtrFaceCrop { face_index, left: 0.25, top: 0.5, width: 0.125, height: 0.0625, mask_w: side, mask_h: side, reserved: 0, mask: mask.as_ptr() }
    }

    /// The checked crops reach `Detection::face_crops` in order, borrowing the caller's planes (no copy), and the first crop of a face wins.
    #[test]
    fn crops_are_borrowed_and_the_first_of_a_face_is_used() {
        let (faces, poses, global) = (vec![0.5f64; 478 * 2], vec![0.5f64; 33 * 3], vec![0.0f32; 6 * 4]);
        let (first, second, other) = (vec![0.25f32; 6 * 4], vec![0.75f32; 6 * 9], vec![0.5f32; 6 * 16]);
        let crops = [crop(0, &first, 2), crop(0, &second, 3), crop(1, &other, 4)];
        let det = HtrDetection {
            original_w: 100, original_h: 100, input_w: 100, input_h: 100, kinds: KIND_FACE | KIND_POSE | KIND_SEGMENTATION, face_count: 2,
            face_points: FACE_POINTS, pose_count: 1, pose_points: POSE_POINTS, mask_w: 2, mask_h: 2, crop_count: 3,
            faces: [faces.as_slice(), faces.as_slice()].concat().leak().as_ptr(), poses: poses.as_ptr(), mask: global.as_ptr(), crops: crops.as_ptr(),
        };
        let floats = check_detection(&det).unwrap();
        let read = unsafe { read_detection(&det, floats) };
        assert_eq!(read.face_crops.len(), 3);
        assert_eq!(read.face_crops.iter().map(|crop| crop.face_index).collect::<Vec<_>>(), [0, 0, 1]);
        assert_eq!(read.face_crops[0].masks.plane(1).as_ptr(), first[4..].as_ptr());
        assert_eq!((read.face_crops[1].masks.width, read.face_crops[1].masks.height), (3, 3));
        let chosen = read.face_crop(0).unwrap();
        assert_eq!((chosen.left, chosen.top, chosen.width, chosen.height), (0.25, 0.5, 0.125, 0.0625));
        assert_eq!(chosen.masks.plane(0).as_ptr(), first.as_ptr());
        assert_eq!(read.face_crop(1).unwrap().masks.plane(5).len(), 16);
        assert!(read.face_crop(2).is_none());
    }
}

#[repr(C)]
#[derive(Default, Debug, PartialEq)]
pub struct HtrFrameQuality {
    pub mean_y: f64,
    pub laplacian_variance: f64,
}

/// # Safety
/// The caller supplies one readable allocation covering the plane, stable for
/// the duration of the call, and writable storage for one output record.
#[no_mangle]
pub unsafe extern "C" fn htr_frame_quality(
    y: *const u8, y_len: usize, width: u32, height: u32, stride: usize,
    left: u32, top: u32, right: u32, bottom: u32, out: *mut HtrFrameQuality,
) -> i32 {
    catch_unwind(|| -> Result<(), i32> {
        check_pointer(y)?;
        check_pointer(out)?;
        if right > width || bottom > height || right.saturating_sub(left) < 3
            || bottom.saturating_sub(top) < 3 || stride < width as usize {
            return Err(HTR_ERR_SIZE);
        }
        let span = (height as usize - 1).checked_mul(stride)
            .and_then(|n| n.checked_add(width as usize)).ok_or(HTR_ERR_SIZE)?;
        if span > y_len || y_len > isize::MAX as usize || (y as usize).checked_add(y_len).is_none()
            || (out as usize).checked_add(size_of::<HtrFrameQuality>()).is_none() {
            return Err(HTR_ERR_SIZE);
        }
        let plane = unsafe { std::slice::from_raw_parts(y, span) };
        let quality = crate::frame::measure(plane, stride, left as usize..right as usize, top as usize..bottom as usize);
        unsafe { out.write(quality) };
        Ok(())
    }).unwrap_or(Err(HTR_ERR_PANIC)).err().unwrap_or(HTR_OK)
}
