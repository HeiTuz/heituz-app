//! The S1 skin-analysis C ABI (plan 8.2 S1): htr_build_skin_base wraps the product's
//! build_skin_base_for_render (skin/pack.rs), whose SkinBase carries the mask planes, the reference tone and
//! the face_width/mouth_open metadata. The spot brush (the candidate list) is excluded from v1:
//! computed by the product, not exposed here.
//!
//! Ownership and validation follow ffi.rs (plan 7.3-7.4): the caller owns every buffer, nothing is
//! kept past the call, input validation happens only at this boundary, and guard turns a panic
//! into -7.

use std::slice;

use crate::detection::{FaceCrop, SEGMENT_CLASS_COUNT};
use crate::face::weights::MAX_GRID_CELLS;
use crate::ffi::{
    check_detection, guard, read_detection, HtrDetection, HTR_ERR_ALIGN, HTR_ERR_NULL,
    HTR_ERR_SIZE,
};
use crate::skin::pack::build_skin_base_for_render;
use crate::skin::sampler::{CropSegmentation, Segmentation as SkinSegmentation};
use crate::skin::spots::RgbaImage;

/// The skin metadata (header HtrSkinInfo): f64 only, so the 48-byte layout has no padding.
#[repr(C)]
#[derive(Debug, Default, Clone, Copy, PartialEq)]
pub struct HtrSkinInfo {
    /// The skin RGB mean per channel in [0, 1] (the product's reference tone).
    pub mean: [f64; 3],
    /// The eye-circle band tone ratio.
    pub circle_ratio: f64,
    /// The selected face's width in normalized units (0 without a face).
    pub face_width: f64,
    /// 0.0 or 1.0 (the mask build's mouth flag).
    pub mouth_open: f64,
}

const _: () = assert!(std::mem::size_of::<HtrSkinInfo>() == 48);

fn aligned<T>(ptr: *const T) -> bool {
    ptr as usize % std::mem::align_of::<T>() == 0
}

/// Two caller ranges must not overlap (plan 7.4's alias rule for this entry).
pub(crate) fn overlaps(a: *const u8, a_len: usize, b: *const u8, b_len: usize) -> bool {
    let (a0, b0) = (a as usize, b as usize);
    a0.saturating_add(a_len) > b0 && b0.saturating_add(b_len) > a0
}

/// 인자 검사(계획 7.4): null, 크기, 상한, 길이, 겹침, 정렬. 통과하면 (rgba_bytes, masks_bytes).
///
/// # Safety
/// 포인터가 null이 아니면 각 버퍼는 명시한 길이만큼 읽거나 쓸 수 있어야 한다(길이는 여기서 검사).
unsafe fn check_skin_args(
    det: *const HtrDetection,
    small_rgba: *const u8,
    small_rgba_bytes: usize,
    small_w: u32,
    small_h: u32,
    out_masks: *mut u8,
    out_bytes: usize,
    out_info: *const HtrSkinInfo,
) -> Result<(usize, usize), i32> {
    if small_rgba.is_null() || out_masks.is_null() || out_info.is_null() {
        return Err(HTR_ERR_NULL);
    }
    if small_w == 0 || small_h == 0 {
        return Err(HTR_ERR_SIZE);
    }
    let pixels = (small_w as usize)
        .checked_mul(small_h as usize)
        .ok_or(HTR_ERR_SIZE)?;
    if pixels > MAX_GRID_CELLS {
        return Err(HTR_ERR_SIZE);
    }
    let rgba_bytes = pixels.checked_mul(4).ok_or(HTR_ERR_SIZE)?;
    if small_rgba_bytes != rgba_bytes {
        return Err(HTR_ERR_SIZE);
    }
    let masks_bytes = rgba_bytes.checked_mul(3).ok_or(HTR_ERR_SIZE)?;
    if out_bytes < masks_bytes {
        return Err(HTR_ERR_SIZE);
    }
    if overlaps(out_masks, masks_bytes, small_rgba, rgba_bytes)
        || overlaps(
            out_masks,
            masks_bytes,
            out_info.cast(),
            std::mem::size_of::<HtrSkinInfo>(),
        )
        || overlaps(
            small_rgba,
            rgba_bytes,
            out_info.cast(),
            std::mem::size_of::<HtrSkinInfo>(),
        )
    {
        return Err(HTR_ERR_SIZE);
    }
    if !aligned(det) || !aligned(out_info) {
        return Err(HTR_ERR_ALIGN);
    }
    Ok((rgba_bytes, masks_bytes))
}

/// The detection's planes are already borrowed views of the caller's buffers for one call, so the
/// skin analysis reads them through borrowed slices (no per-class copy of the 6 * w * h grids).
fn convert_segmentation<'a>(source: &crate::detection::Segmentation<'a>) -> SkinSegmentation<'a> {
    SkinSegmentation {
        width: source.width,
        height: source.height,
        classes: (0..SEGMENT_CLASS_COUNT).map(|class| source.plane(class)).collect(),
    }
}

fn convert_crop<'a>(crop: &FaceCrop<'a>) -> CropSegmentation<'a> {
    CropSegmentation {
        face_index: crop.face_index,
        left: crop.left,
        top: crop.top,
        width: crop.width,
        height: crop.height,
        masks_width: crop.masks.width,
        masks_height: crop.masks.height,
        masks: (0..SEGMENT_CLASS_COUNT).map(|class| crop.masks.plane(class)).collect(),
    }
}

/// The skin blend divides by the crop rect's width and height (sampler.rs crop_weight), so a NaN,
/// infinite or non-positive extent would poison the masks. The shared warp path (check_crops in
/// ffi.rs) keeps its own contract; this check is the skin entry's own (S1).
fn check_crop_rects(detection: &crate::detection::Detection) -> Result<(), i32> {
    for crop in &detection.face_crops {
        let (width, height) = (crop.width, crop.height);
        let finite_extents = width.is_finite() && height.is_finite() && width > 0.0 && height > 0.0;
        if !finite_extents || !crop.left.is_finite() || !crop.top.is_finite() {
            return Err(HTR_ERR_SIZE);
        }
    }
    Ok(())
}

/// 검사를 통과한 입력으로 제품 분석을 돌리고 호출자 버퍼에 쓴다.
///
/// # Safety
/// check_skin_args와 check_detection/read_detection의 계약을 만족하는 포인터만 온다.
unsafe fn write_skin_base<'a>(
    det: *const HtrDetection,
    detection: Option<&'a crate::detection::Detection<'a>>,
    small_rgba: *const u8,
    small_w: u32,
    small_h: u32,
    selected: u32,
    scope_all: u8,
    out_masks: *mut u8,
    rgba_bytes: usize,
    masks_bytes: usize,
    out_info: *mut HtrSkinInfo,
) -> i32 {
    let det_ref = detection;
    if let Some(det) = det_ref {
        if let Err(code) = check_crop_rects(det) {
            return code;
        }
    }
    let faces: &[Vec<[f64; 2]>] = det_ref.map(|d| d.faces.as_slice()).unwrap_or(&[]);
    let segmentation = det_ref
        .and_then(|d| d.segmentation.as_ref())
        .map(convert_segmentation);
    let crops: Vec<CropSegmentation> = det_ref
        .iter()
        .flat_map(|d| d.face_crops.iter().map(convert_crop))
        .collect();
    let raw = RgbaImage {
        data: slice::from_raw_parts(small_rgba, rgba_bytes),
        width: small_w as usize,
        height: small_h as usize,
    };
    // 원본 비율은 검출의 original 크기에서 온다(mask.rs: detection.original.width / height).
    let original_ratio = det
        .as_ref()
        .map(|d| d.original_w as f64 / d.original_h as f64)
        .unwrap_or(1.0);
    let selected_index = selected as usize;
    let scope_all = scope_all != 0;
    let base = build_skin_base_for_render(
        faces, segmentation.as_ref(), &crops, &raw, selected_index, scope_all, original_ratio,
    );
    if base.mask.len() != rgba_bytes || base.mask2.len() != rgba_bytes || base.mask3.len() != rgba_bytes
    {
        return HTR_ERR_SIZE;
    }
    let out = slice::from_raw_parts_mut(out_masks, masks_bytes);
    out[..rgba_bytes].copy_from_slice(&base.mask);
    out[rgba_bytes..rgba_bytes * 2].copy_from_slice(&base.mask2);
    out[rgba_bytes * 2..].copy_from_slice(&base.mask3);
    out_info.write(HtrSkinInfo {
        mean: base.mean,
        circle_ratio: base.circle_ratio,
        face_width: base.face_width,
        mouth_open: if base.mouth_open { 1.0 } else { 0.0 },
    });
    0
}

/// # Safety
/// det is NULL or points at a valid HtrDetection whose arrays hold the counts it states;
/// small_rgba at small_rgba_bytes readable bytes; out_masks at out_bytes writable bytes;
/// out_info at one writable, 8-byte-aligned HtrSkinInfo.
#[no_mangle]
pub unsafe extern "C" fn htr_build_skin_base(
    det: *const HtrDetection,
    small_rgba: *const u8,
    small_rgba_bytes: usize,
    small_w: u32,
    small_h: u32,
    selected: u32,
    scope_all: u8,
    out_masks: *mut u8,
    out_bytes: usize,
    out_info: *mut HtrSkinInfo,
) -> i32 {
    guard(|| {
        let (rgba_bytes, masks_bytes) = match check_skin_args(
            det, small_rgba, small_rgba_bytes, small_w, small_h, out_masks, out_bytes, out_info,
        ) {
            Ok(sizes) => sizes,
            Err(code) => return code,
        };
        out_info.write(HtrSkinInfo::default());
        let detection = match det.as_ref() {
            None => None,
            Some(det) => match check_detection(det) {
                Err(code) => return code,
                Ok(mask_floats) => Some(read_detection(det, mask_floats)),
            },
        };
        write_skin_base(
            det, detection.as_ref(), small_rgba, small_w, small_h, selected, scope_all,
            out_masks, rgba_bytes, masks_bytes, out_info,
        )
    })
}

#[cfg(test)]
mod tests;
