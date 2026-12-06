//! C ABI 2 face crop segmentations: each way a crop array can be wrong has its own code, and a good crop is accepted (the part of the
//! crops the core keeps is checked in src/ffi.rs; `warp_info` carries the f64 fold-relaxation gains).
use std::ptr::null;

use retouch_core::compose::WarpMap;
use retouch_core::ffi::*;

const CELLS: usize = 256 * 512 * 2;

/// A recipe that draws a map from `legs` alone: no face key, so the detection is only read, never drawn from.
fn recipe() -> Vec<u8> {
    let face_values = retouch_core::recipe::FACE_KEYS.iter().map(|k| format!(r#""{k}":0"#)).collect::<Vec<_>>().join(",");
    format!(
        r#"{{"body":{{"neck":0.2,"waist":0.5,"feet":0.9,"torso":0,"legs":1,"bodyWidth":0,"waistLeft":0,"waistRight":0,"thigh":0,"shank":0,"keepHeight":false,"manual":false}},"face":{{"selected":0,"values":{{{face_values}}},"right":{{}},"unlinked":[]}},"otherFaces":{{}}}}"#
    )
    .into_bytes()
}

struct Buffers {
    faces: Vec<f64>,
    poses: Vec<f64>,
    mask: Vec<f32>,
    /// One crop of 4 x 4 per entry (6 planes each).
    crop_masks: Vec<Vec<f32>>,
}

fn buffers(crops: usize) -> Buffers {
    Buffers { faces: vec![0.5; 2 * 478 * 2], poses: vec![0.5; 33 * 3], mask: vec![0.0; 6 * 64], crop_masks: vec![vec![0.5; 6 * 16]; crops] }
}

fn crop(index: u32, mask: &[f32]) -> HtrFaceCrop {
    HtrFaceCrop { face_index: index, left: 0.1, top: 0.2, width: 0.3, height: 0.4, mask_w: 4, mask_h: 4, reserved: 0, mask: mask.as_ptr() }
}

fn crops_of(b: &Buffers) -> Vec<HtrFaceCrop> {
    b.crop_masks.iter().enumerate().map(|(i, mask)| crop((i % 2) as u32, mask)).collect()
}

fn detection(b: &Buffers, crops: &[HtrFaceCrop]) -> HtrDetection {
    HtrDetection {
        original_w: 1080, original_h: 1440, input_w: 540, input_h: 720, kinds: KIND_FACE | KIND_POSE | KIND_SEGMENTATION,
        face_count: 2, face_points: 478, pose_count: 1, pose_points: 33, mask_w: 8, mask_h: 8, crop_count: crops.len() as u32,
        faces: b.faces.as_ptr(), poses: b.poses.as_ptr(), mask: b.mask.as_ptr(), crops: if crops.is_empty() { null() } else { crops.as_ptr() },
    }
}

fn code(det: &HtrDetection) -> i32 {
    let json = recipe();
    let mut info = HtrWarpInfo::default();
    unsafe { htr_compose_warp(det, json.as_ptr(), json.len(), vec![0f32; CELLS].as_mut_ptr(), CELLS, &mut info) }
}

/// The code of the standard two-crop detection after `edit` changed the detection or the crop array.
fn edited(edit: impl FnOnce(&mut HtrDetection, &mut Vec<HtrFaceCrop>)) -> i32 {
    let b = buffers(2);
    let mut crops = crops_of(&b);
    let mut det = detection(&b, &crops);
    edit(&mut det, &mut crops);
    code(&det)
}

#[test]
fn good_crops_are_accepted() {
    assert_eq!(edited(|_, _| {}), 0);
    // none, the most, two crops of one face, and a larger mask
    let b = buffers(0);
    assert_eq!(code(&detection(&b, &[])), 0);
    let b = buffers(4);
    assert_eq!(code(&detection(&b, &crops_of(&b))), 0);
    let big = vec![0.0f32; 6 * 4096];
    let mut one = crop(1, &big);
    (one.mask_w, one.mask_h) = (4096, 1);
    let b = buffers(0);
    assert_eq!(code(&detection(&b, &[one, { let mut c = crop(1, &big); (c.mask_w, c.mask_h) = (1, 4096); c }])), 0);
}

/// Without crops the array is ignored, whatever it points at.
#[test]
fn the_crop_array_is_ignored_without_crops() {
    let b = buffers(0);
    let mut det = detection(&b, &[]);
    det.crops = 3 as *const HtrFaceCrop;
    assert_eq!(code(&det), 0);
}

#[test]
fn crop_count_is_at_most_four() {
    let b = buffers(5);
    assert_eq!(code(&detection(&b, &crops_of(&b))), -2);
}

/// Everything else is valid in each case, so only the crop clause can say -2 (without the segmentation bit the global mask is 0 x 0).
#[test]
fn crops_need_the_face_and_segmentation_bits() {
    assert_eq!(edited(|det, _| (det.kinds, det.mask_w, det.mask_h, det.mask) = (KIND_FACE | KIND_POSE, 0, 0, null())), -2);
    // without the face bit there are no faces to name either, so the face index check would also say -2 here
    assert_eq!(edited(|det, _| (det.kinds, det.face_count, det.faces) = (KIND_POSE | KIND_SEGMENTATION, 0, null())), -2);
    assert_eq!(edited(|det, _| (det.kinds, det.pose_count, det.poses) = (KIND_SEGMENTATION | KIND_FACE, 0, null())), 0);
}

#[test]
fn a_crop_names_a_detected_face() {
    assert_eq!(edited(|_, crops| crops[1].face_index = 2), -2);
    assert_eq!(edited(|_, crops| crops[0].face_index = u32::MAX), -2);
    assert_eq!(edited(|det, crops| { det.face_count = 1; crops[1].face_index = 0; }), 0);
    assert_eq!(edited(|det, _| det.face_count = 1), -2);
}

/// `reserved` is 0 for now: a crop that sets it is refused as a size error, before its mask pointer is looked at.
#[test]
fn a_crop_must_leave_the_reserved_word_zero() {
    for reserved in [1, 0x8000_0000, u32::MAX] {
        assert_eq!(edited(|_, crops| crops[1].reserved = reserved), -2, "{reserved}");
    }
    assert_eq!(edited(|_, crops| { crops[0].reserved = 1; crops[0].mask = null(); }), -2);
}

/// The mask sides are 1..=4096 like the global mask's.
#[test]
fn crop_mask_sides_are_limited() {
    for (w, h) in [(0, 4), (4, 0), (0, 0), (4097, 4), (4, 4097), (u32::MAX, 4)] {
        assert_eq!(edited(|_, crops| (crops[1].mask_w, crops[1].mask_h) = (w, h)), -2, "{w} x {h}");
    }
}

#[test]
fn the_crop_array_and_every_mask_are_required_and_aligned() {
    assert_eq!(edited(|det, _| det.crops = null()), -1);
    assert_eq!(edited(|_, crops| crops[0].mask = null()), -1);
    assert_eq!(edited(|_, crops| crops[1].mask = null()), -1);
    let b = buffers(2);
    let crops = crops_of(&b);
    let mut det = detection(&b, &crops);
    det.crops = (crops.as_ptr() as *const u8).wrapping_add(4) as *const HtrFaceCrop;
    assert_eq!(code(&det), -6);
    for i in 0..2 {
        let mut crops = crops_of(&b);
        crops[i].mask = (b.crop_masks[i].as_ptr() as *const u8).wrapping_add(1) as *const f32;
        assert_eq!(code(&detection(&b, &crops)), -6, "crop {i}");
    }
}

/// A size error is reported before a pointer one, so a bad crop never gets its pointer dereferenced.
#[test]
fn sizes_are_judged_before_pointers() {
    assert_eq!(edited(|_, crops| { crops[0].face_index = 9; crops[0].mask = null(); }), -2);
    assert_eq!(edited(|det, _| { det.crop_count = 5; det.crops = null(); }), -2);
}

#[test]
fn warp_info_carries_the_relaxation_gains_as_f64() {
    let map = |face_relax: Vec<(u32, f64)>| WarpMap { data: Vec::new(), width: 256, height: 512, height_scale: 1.5, face_relax };
    let none = warp_info(&map(vec![]));
    assert_eq!((none.has_map, none.width, none.height, none.height_scale, none.relax_count), (1, 256, 512, 1.5, 0));
    assert_eq!((none.relax_face, none.relax_gain), ([0; MAX_RELAX], [0.0; MAX_RELAX]));
    // 1 - 13 * 0.05 by repeated subtraction is not the product form: the f64 bits survive
    let mut gain = 1.0f64;
    for _ in 0..13 {
        gain -= 0.05;
    }
    assert_ne!(gain.to_bits(), (1.0 - 13.0 * 0.05f64).to_bits());
    let info = warp_info(&map(vec![(0, gain), (3, 0.0)]));
    assert_eq!((info.relax_count, info.relax_face), (2, [0, 3, 0, 0]));
    assert_eq!(info.relax_gain.map(f64::to_bits), [gain.to_bits(), 0, 0, 0]);
    assert!(info.relax_gain[0] != (gain as f32) as f64, "an f32 would have rounded it");
    // a detection has at most MAX_FACES faces, so no more than MAX_RELAX faces can be eased (`warp_info` asserts it in a debug build)
    let full = warp_info(&map((0..MAX_RELAX as u32).map(|face| (face, 0.5)).collect()));
    assert_eq!(full.relax_count as usize, MAX_RELAX);
}
