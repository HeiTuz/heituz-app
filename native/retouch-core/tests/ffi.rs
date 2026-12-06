//! C ABI behaviour (plan 7.4): every failure has its own negative code and a clean run matches the Rust entry point.
use std::ffi::CStr;
use std::mem::{align_of, offset_of, size_of};
use std::ptr::{null, null_mut};

use retouch_core::compose::compose_recipe_json;
use retouch_core::detection::{Detection, Point, Segmentation};
use retouch_core::ffi::*;
use retouch_core::skin_ffi::HtrSkinInfo;

const CELLS: usize = 256 * 512 * 2;

fn recipe(body_extra: &str) -> Vec<u8> {
    let face_values = retouch_core::recipe::FACE_KEYS.iter().map(|k| format!(r#""{k}":0"#)).collect::<Vec<_>>().join(",");
    format!(
        r#"{{"body":{{"neck":0.2,"waist":0.5,"feet":0.9,"torso":0,"legs":0,"bodyWidth":0,"waistLeft":0,"waistRight":0,"thigh":0,"shank":0,"keepHeight":false,"manual":false{body_extra}}},"face":{{"selected":0,"values":{{{face_values}}},"right":{{}},"unlinked":[]}},"otherFaces":{{}}}}"#
    )
    .into_bytes()
}

fn legs() -> Vec<u8> {
    String::from_utf8(recipe("")).unwrap().replace(r#""legs":0"#, r#""legs":1"#).into_bytes()
}

struct Buffers {
    faces: Vec<f64>,
    poses: Vec<f64>,
    mask: Vec<f32>,
}

fn detection(b: &Buffers) -> HtrDetection {
    HtrDetection {
        original_w: 1080,
        original_h: 1440,
        input_w: 540,
        input_h: 720,
        kinds: KIND_FACE | KIND_POSE | KIND_SEGMENTATION,
        face_count: 1,
        face_points: 478,
        pose_count: 1,
        pose_points: 33,
        mask_w: 8,
        mask_h: 8,
        crop_count: 0,
        faces: b.faces.as_ptr(),
        poses: b.poses.as_ptr(),
        mask: b.mask.as_ptr(),
        crops: null(),
    }
}

fn buffers() -> Buffers {
    Buffers { faces: vec![0.5; 478 * 2], poses: vec![0.5; 33 * 3], mask: vec![0.0; 6 * 64] }
}

fn call(det: *const HtrDetection, json: &[u8], out: &mut [f32]) -> (i32, HtrWarpInfo) {
    let mut info = HtrWarpInfo { has_map: 9, ..Default::default() };
    let code = unsafe { htr_compose_warp(det, json.as_ptr(), json.len(), out.as_mut_ptr(), out.len(), &mut info) };
    (code, info)
}

/// Field offsets and sizes: the same numbers as the `_Static_assert`s of the header (ABI 2, 64-bit pointers).
#[test]
fn layout_matches_the_header() {
    assert_eq!((size_of::<HtrDetection>(), align_of::<HtrDetection>()), (80, 8));
    assert_eq!((size_of::<HtrFaceCrop>(), align_of::<HtrFaceCrop>()), (40, 8));
    assert_eq!((size_of::<HtrWarpInfo>(), align_of::<HtrWarpInfo>()), (72, 8));
    assert_eq!((size_of::<HtrSkinInfo>(), align_of::<HtrSkinInfo>()), (48, 8));
    assert_eq!(
        [offset_of!(HtrSkinInfo, mean), offset_of!(HtrSkinInfo, circle_ratio), offset_of!(HtrSkinInfo, face_width),
            offset_of!(HtrSkinInfo, mouth_open)],
        [0, 24, 32, 40]
    );
    assert_eq!(
        [offset_of!(HtrDetection, mask_w), offset_of!(HtrDetection, mask_h), offset_of!(HtrDetection, crop_count), offset_of!(HtrDetection, faces),
            offset_of!(HtrDetection, poses), offset_of!(HtrDetection, mask), offset_of!(HtrDetection, crops)],
        [36, 40, 44, 48, 56, 64, 72]
    );
    assert_eq!(
        [offset_of!(HtrFaceCrop, face_index), offset_of!(HtrFaceCrop, left), offset_of!(HtrFaceCrop, top), offset_of!(HtrFaceCrop, width),
            offset_of!(HtrFaceCrop, height), offset_of!(HtrFaceCrop, mask_w), offset_of!(HtrFaceCrop, mask_h), offset_of!(HtrFaceCrop, reserved),
            offset_of!(HtrFaceCrop, mask)],
        [0, 4, 8, 12, 16, 20, 24, 28, 32]
    );
    assert_eq!(
        [offset_of!(HtrWarpInfo, height_scale), offset_of!(HtrWarpInfo, relax_count), offset_of!(HtrWarpInfo, relax_face),
            offset_of!(HtrWarpInfo, reserved), offset_of!(HtrWarpInfo, relax_gain)],
        [12, 16, 20, 36, 40]
    );
    let header = include_str!("../include/heituz_retouch.h");
    for name in ["htr_abi_version", "htr_compose_warp", "htr_encode_png", "htr_error_name", "htr_build_skin_base", "HtrDetection", "HtrFaceCrop", "HtrWarpInfo", "HtrSkinInfo", "HTR_PNG_MAX_PIXELS"] {
        assert!(header.contains(name), "{name}");
    }
    for size in ["HtrDetection) == 80", "HtrFaceCrop) == 40", "HtrWarpInfo) == 72", "HtrSkinInfo) == 48"] {
        assert!(header.contains(size), "{size}");
    }
    assert_eq!(htr_abi_version(), 5);
    assert!(header.contains("#define HTR_ABI_VERSION 5u"));
}

#[test]
fn map_and_no_map() {
    let mut out = vec![0f32; CELLS];
    let json = legs();
    let (code, info) = call(null(), &json, &mut out);
    assert_eq!(code, 0);
    let expected = compose_recipe_json(&json, None).unwrap().unwrap();
    assert_eq!((info.has_map, info.width, info.height), (1, 256, 512));
    assert_eq!(info.height_scale.to_bits(), expected.height_scale.to_bits());
    assert!(out.iter().zip(&expected.data).all(|(a, b)| a.to_bits() == b.to_bits()));
    // an oversized buffer is fine; a recipe that moves nothing gives has_map 0 and a zeroed info
    let mut big = vec![0f32; CELLS + 7];
    let (code, info) = call(null(), &recipe(""), &mut big);
    assert_eq!((code, info), (0, HtrWarpInfo::default()));
    assert!(big.iter().all(|v| *v == 0.0));
    // a full valid detection is accepted
    let b = buffers();
    let det = detection(&b);
    assert_eq!(call(&det, &json, &mut out).0, 0);
}

#[test]
fn null_arguments() {
    let mut out = vec![0f32; CELLS];
    let json = legs();
    let mut info = HtrWarpInfo::default();
    unsafe {
        assert_eq!(htr_compose_warp(null(), null(), 0, out.as_mut_ptr(), CELLS, &mut info), -1);
        assert_eq!(htr_compose_warp(null(), json.as_ptr(), json.len(), null_mut(), CELLS, &mut info), -1);
        assert_eq!(htr_compose_warp(null(), json.as_ptr(), json.len(), out.as_mut_ptr(), CELLS, null_mut()), -1);
    }
    let b = buffers();
    let mut det = detection(&b);
    det.faces = null();
    assert_eq!(call(&det, &json, &mut out).0, -1);
}

#[test]
fn size_errors() {
    let json = legs();
    let mut small = vec![0f32; CELLS - 1];
    assert_eq!(call(null(), &json, &mut small).0, -2);
    let mut out = vec![0f32; CELLS];
    let b = buffers();
    for edit in [
        |d: &mut HtrDetection| d.face_count = 5,
        |d: &mut HtrDetection| d.pose_count = 5,
        |d: &mut HtrDetection| d.input_w = 0,
        |d: &mut HtrDetection| d.kinds = 8,
        |d: &mut HtrDetection| d.mask_w = 4097,
        |d: &mut HtrDetection| d.kinds = KIND_POSE,
    ] {
        let mut det = detection(&b);
        edit(&mut det);
        assert_eq!(call(&det, &json, &mut out).0, -2);
    }
}

/// The status of one call on the standard buffers, with `edit` applied to the detection first.
fn status(b: &Buffers, edit: impl FnOnce(&mut HtrDetection)) -> i32 {
    let mut det = detection(b);
    edit(&mut det);
    call(&det, &legs(), &mut vec![0f32; CELLS]).0
}

/// With the segmentation bit on a side is 1..=4096; the size is judged before the buffer is read (`buffers` holds 6 * 8 * 8 floats).
#[test]
fn mask_sides_are_limited() {
    let b = buffers();
    for (w, h) in [(0, 8), (8, 0), (0, 0), (8, 4097), (4097, 8)] {
        assert_eq!(status(&b, |d| (d.mask_w, d.mask_h) = (w, h)), -2, "{w} x {h}");
    }
    // the longest sides are accepted (6 * 4096 floats each)
    let long = Buffers { mask: vec![0.0; 6 * 4096], ..buffers() };
    for (w, h) in [(4096, 1), (1, 4096)] {
        assert_eq!(status(&long, |d| (d.mask_w, d.mask_h) = (w, h)), 0, "{w} x {h}");
    }
}

#[test]
fn mask_pointer_is_required_with_the_bit() {
    assert_eq!(status(&buffers(), |d| d.mask = null()), -1);
    // segmentation alone (no face, no pose) is a complete detection
    assert_eq!(status(&buffers(), |d| (d.kinds, d.face_count, d.pose_count) = (KIND_SEGMENTATION, 0, 0)), 0);
}

/// Without the segmentation bit no mask is read: size 0 is fine with or without a pointer, any other size is refused. Face and pose
/// are valid here, so only the mask clause can say -2 (`kinds = KIND_POSE` alone fails the face clause instead).
#[test]
fn mask_size_needs_the_bit() {
    let b = buffers();
    let off = |d: &mut HtrDetection| d.kinds = KIND_FACE | KIND_POSE;
    assert_eq!(status(&b, |d| { off(d); (d.mask_w, d.mask_h) = (0, 0); }), 0);
    assert_eq!(status(&b, |d| { off(d); (d.mask_w, d.mask_h, d.mask) = (0, 0, null()); }), 0);
    for (w, h) in [(8, 0), (0, 8), (8, 8)] {
        assert_eq!(status(&b, |d| { off(d); (d.mask_w, d.mask_h) = (w, h); }), -2, "{w} x {h}");
    }
}

#[test]
fn misaligned_pointers() {
    let json = legs();
    let mut out = vec![0f32; CELLS + 1];
    let mut info = HtrWarpInfo::default();
    let skewed = (out.as_mut_ptr() as *mut u8).wrapping_add(1) as *mut f32;
    assert_eq!(unsafe { htr_compose_warp(null(), json.as_ptr(), json.len(), skewed, CELLS, &mut info) }, -6);
    let b = buffers();
    let mut det = detection(&b);
    det.faces = (b.faces.as_ptr() as *const u8).wrapping_add(4) as *const f64;
    assert_eq!(call(&det, &json, &mut vec![0f32; CELLS]).0, -6);
    let mut det = detection(&b);
    det.mask = (b.mask.as_ptr() as *const u8).wrapping_add(1) as *const f32;
    assert_eq!(call(&det, &json, &mut vec![0f32; CELLS]).0, -6);
    let mut det = detection(&b);
    det.poses = (b.poses.as_ptr() as *const u8).wrapping_add(4) as *const f64;
    assert_eq!(call(&det, &json, &mut vec![0f32; CELLS]).0, -6);
    // the detection struct itself
    let det = detection(&b);
    let skewed_det = (&det as *const HtrDetection as *const u8).wrapping_add(4) as *const HtrDetection;
    assert_eq!(call(skewed_det, &json, &mut vec![0f32; CELLS]).0, -6);
}

/// A misaligned `out_info` is refused before anything is written to it.
#[test]
fn misaligned_out_info_is_left_untouched() {
    let json = legs();
    let mut out = vec![0f32; CELLS];
    let mut raw = [0xabab_abab_u32; 20];
    let skewed = (raw.as_mut_ptr() as *mut u8).wrapping_add(1) as *mut HtrWarpInfo;
    assert_eq!(unsafe { htr_compose_warp(null(), json.as_ptr(), json.len(), out.as_mut_ptr(), CELLS, skewed) }, -6);
    assert!(raw.iter().all(|v| *v == 0xabab_abab));
}

#[test]
fn broken_json_and_unsupported() {
    let mut out = vec![0f32; CELLS];
    assert_eq!(call(null(), b"{\"body\":", &mut out).0, -3);
    assert_eq!(call(null(), b"", &mut out).0, -3);
    let excluded = String::from_utf8(recipe(r#","legSegment":0"#)).unwrap();
    let (code, info) = call(null(), excluded.as_bytes(), &mut out);
    assert_eq!((code, info.has_map), (-4, 0));
}

/// The pose crosses the boundary as the core reads it: shoulders and nose at their indices, NaN visibility as `undefined`.
#[test]
fn pose_reaches_the_torso_lane() {
    let json = String::from_utf8(recipe(r#","neckLength":1,"neckLengthVersion":1"#)).unwrap().replace(r#""torso":0"#, r#""torso":1"#);
    let mut b = buffers();
    let mut points = Vec::new();
    for i in 0..33 {
        let (x, y, visibility) = match i {
            0 => (0.5, 0.1, f64::NAN),
            11 => (0.58, 0.21, 0.9),
            12 => (0.43, 0.19, 0.9),
            _ => (0.5, 0.5, 0.1),
        };
        b.poses[i * 3..i * 3 + 3].copy_from_slice(&[x, y, visibility]);
        points.push(Point { x, y, visibility: if visibility.is_nan() { None } else { Some(visibility) } });
    }
    let det = detection(&b);
    let mut out = vec![0f32; CELLS];
    assert_eq!(call(&det, json.as_bytes(), &mut out).0, 0);
    let with_pose = compose_recipe_json(json.as_bytes(), Some(&Detection { poses: vec![points], ..Default::default() })).unwrap().unwrap();
    assert!(out.iter().zip(&with_pose.data).all(|(a, b)| a.to_bits() == b.to_bits()));
    // without a detection the shoulder line falls back to body.neck and the whole width moves: a different map
    let mut bare = vec![0f32; CELLS];
    assert_eq!(call(null(), json.as_bytes(), &mut bare).0, 0);
    assert!(out.iter().zip(&bare).any(|(a, b)| a.to_bits() != b.to_bits()));
}

/// The face landmarks cross the boundary too: the body width lane spares the head they describe, so a core that dropped them
/// would draw a different map (checked against a detection without faces).
#[test]
fn faces_reach_the_body_width_lane() {
    let json = String::from_utf8(recipe(r#","bodyWidthVersion":2"#)).unwrap().replace(r#""bodyWidth":0"#, r#""bodyWidth":1"#);
    let mut b = buffers();
    let mut points = Vec::new();
    for i in 0..33 {
        let (x, y) = match i {
            0 => (0.5, 0.1),
            11 => (0.6, 0.25),
            12 => (0.4, 0.25),
            23 => (0.57, 0.5),
            24 => (0.43, 0.5),
            _ => (0.5, 0.5),
        };
        let visibility = if matches!(i, 0 | 11 | 12 | 23 | 24) { 0.9 } else { 0.1 };
        b.poses[i * 3..i * 3 + 3].copy_from_slice(&[x, y, visibility]);
        points.push(Point { x, y, visibility: Some(visibility) });
    }
    let face: Vec<[f64; 2]> = (0..478).map(|i| [0.4 + (i % 7) as f64 * 0.03, 0.05 + (i % 5) as f64 * 0.025]).collect();
    for (i, p) in face.iter().enumerate() {
        b.faces[i * 2..i * 2 + 2].copy_from_slice(p);
    }
    let det = detection(&b);
    let mut out = vec![0f32; CELLS];
    assert_eq!(call(&det, json.as_bytes(), &mut out).0, 0);
    let direct = |faces| {
        let detection = Detection { original_w: 1080, original_h: 1440, faces, poses: vec![points.clone()], ..Detection::default() };
        compose_recipe_json(json.as_bytes(), Some(&detection)).unwrap().unwrap()
    };
    let with_face = direct(vec![face]);
    assert!(out.iter().zip(&with_face.data).all(|(a, b)| a.to_bits() == b.to_bits()));
    assert!(out.iter().zip(&direct(Vec::new()).data).any(|(a, b)| a.to_bits() != b.to_bits()));
}

/// The image size and the pose cross the boundary: the body blobs work in the pixels of `original_w` x `original_h`, so a core that read
/// another size, or no pose, would draw another map (or none).
#[test]
fn size_and_pose_reach_the_body_blobs() {
    let json = String::from_utf8(recipe(r#","chest":1"#)).unwrap();
    let mut b = buffers();
    let mut points = Vec::new();
    for i in 0..33 {
        let (x, y) = match i {
            11 => (0.6, 0.25),
            12 => (0.4, 0.25),
            _ => (0.5, 0.5),
        };
        let visibility = if matches!(i, 11 | 12) { 0.9 } else { 0.1 };
        b.poses[i * 3..i * 3 + 3].copy_from_slice(&[x, y, visibility]);
        points.push(Point { x, y, visibility: Some(visibility) });
    }
    let det = detection(&b);
    let mut out = vec![0f32; CELLS];
    let (code, info) = call(&det, json.as_bytes(), &mut out);
    assert_eq!((code, info.has_map), (0, 1));
    let direct = |size: [u32; 2]| {
        let detection = Detection { original_w: size[0], original_h: size[1], poses: vec![points.clone()], ..Detection::default() };
        compose_recipe_json(json.as_bytes(), Some(&detection)).unwrap()
    };
    let same = direct([1080, 1440]).unwrap();
    assert!(out.iter().zip(&same.data).all(|(a, b)| a.to_bits() == b.to_bits()));
    assert!(out.iter().zip(&direct([1440, 1080]).unwrap().data).any(|(a, b)| a.to_bits() != b.to_bits()));
    // without a pose no blob is drawn: the plain map
    let mut bare = vec![0f32; CELLS];
    assert_eq!(call(null(), json.as_bytes(), &mut bare).0, 0);
    assert!(out.iter().zip(&bare).any(|(a, b)| a.to_bits() != b.to_bits()));
}

/// The segmentation mask crosses the boundary too: the waist contour reads the person's edges from it, so a core that dropped it
/// (or read another size) would draw the plain map. The mask here is 32 x 32, not the 8 x 8 of `buffers`, and not 256 x 256.
#[test]
fn mask_reaches_the_waist_contour() {
    let json = String::from_utf8(recipe(r#","waistContourLeft":1,"waistContourRight":-0.5"#)).unwrap();
    let mut b = buffers();
    let mut points = Vec::new();
    for i in 0..33 {
        let (x, y) = match i {
            11 => (0.65, 0.25),
            12 => (0.35, 0.25),
            23 => (0.6, 0.55),
            24 => (0.4, 0.55),
            _ => (0.5, 0.5),
        };
        let visibility = if matches!(i, 11 | 12 | 23 | 24) { 0.9 } else { 0.1 };
        b.poses[i * 3..i * 3 + 3].copy_from_slice(&[x, y, visibility]);
        points.push(Point { x, y, visibility: Some(visibility) });
    }
    // body skin (class 2) in columns 10..22, background (class 0) elsewhere
    const SIDE: usize = 32;
    b.mask = vec![0.0; 6 * SIDE * SIDE];
    for row in 0..SIDE {
        for column in 0..SIDE {
            let class = if (10..22).contains(&column) { 2 } else { 0 };
            b.mask[class * SIDE * SIDE + row * SIDE + column] = 1.0;
        }
    }
    let mut det = detection(&b);
    (det.mask_w, det.mask_h) = (SIDE as u32, SIDE as u32);
    let mut out = vec![0f32; CELLS];
    let (code, info) = call(&det, json.as_bytes(), &mut out);
    assert_eq!((code, info.has_map), (0, 1));
    let direct = |segmentation| {
        let detection = Detection { original_w: 1080, original_h: 1440, poses: vec![points.clone()], segmentation, ..Detection::default() };
        compose_recipe_json(json.as_bytes(), Some(&detection)).unwrap().unwrap()
    };
    let with_mask = direct(Segmentation::new(SIDE, SIDE, &b.mask));
    assert!(out.iter().zip(&with_mask.data).all(|(a, b)| a.to_bits() == b.to_bits()));
    assert!(out.iter().zip(&direct(None).data).any(|(a, b)| a.to_bits() != b.to_bits()));
    // the size the header states is the size the planes are read at: 16 x 64 cuts the same buffer into other rows
    let mut other = detection(&b);
    (other.mask_w, other.mask_h) = (16, 64);
    let mut again = vec![0f32; CELLS];
    assert_eq!(call(&other, json.as_bytes(), &mut again).0, 0);
    let reshaped = direct(Segmentation::new(16, 64, &b.mask));
    assert!(again.iter().zip(&reshaped.data).all(|(a, b)| a.to_bits() == b.to_bits()));
    assert!(again.iter().zip(&out).any(|(a, b)| a.to_bits() != b.to_bits()));
}

#[test]
fn landmark_counts() {
    let mut out = vec![0f32; CELLS];
    let json = legs();
    let b = buffers();
    let mut det = detection(&b);
    det.face_points = 468;
    assert_eq!(call(&det, &json, &mut out).0, -5);
    let mut det = detection(&b);
    det.pose_points = 32;
    assert_eq!(call(&det, &json, &mut out).0, -5);
}

#[test]
fn panic_is_caught() {
    assert_eq!(guard(|| panic!("boom")), -7);
    assert_eq!(guard(|| 0), 0);
}

#[test]
fn error_names_are_static_strings() {
    let name = |code| unsafe { CStr::from_ptr(htr_error_name(code)) }.to_str().unwrap();
    let names: Vec<_> = (-7..=0).map(name).collect();
    assert_eq!(names, ["internal_panic", "misaligned", "landmark_count", "unsupported", "json_error", "size_mismatch", "null_argument", "ok"]);
    assert_eq!(name(-8), "grid_limit");
    assert_eq!(name(-9), "unknown");
    assert_eq!(name(1), "unknown");
}

#[test]
fn frame_quality_uses_only_roi_pixels_and_interior_centers() {
    assert_eq!(size_of::<HtrFrameQuality>(), 16);
    assert_eq!(offset_of!(HtrFrameQuality, laplacian_variance), 8);
    let mut plane = [171u8; 29]; // width 5, height 4, stride 8, no final padding
    for row in 1..4 {
        plane[row * 8 + 1..row * 8 + 5].fill(0);
    }
    plane[18] = 12; // interior responses -48 and +12
    let mut out = HtrFrameQuality::default();
    unsafe {
        assert_eq!(htr_frame_quality(plane.as_ptr(), 29, 5, 4, 8, 1, 1, 5, 4, &mut out), HTR_OK);
        assert_eq!(out.mean_y, 1.0 / 255.0);
        assert_eq!(out.laplacian_variance, 900.0);
        assert_eq!(htr_frame_quality(plane.as_ptr(), 29, 5, 4, 8, 1, 1, 4, 4, &mut out), HTR_OK);
        assert_eq!(out.laplacian_variance, 0.0);
    }
}

#[test]
fn frame_quality_rejects_invalid_views_before_writing() {
    let plane = [255u8; 9];
    let y = plane.as_ptr();
    let mut out = HtrFrameQuality { mean_y: -1.0, laplacian_variance: -2.0 };
    unsafe {
        for (len, stride, left, top, right, bottom) in [
            (8, 3, 0, 0, 3, 3), (9, 2, 0, 0, 3, 3), (9, usize::MAX, 0, 0, 3, 3),
            (usize::MAX, 3, 0, 0, 3, 3), (9, 3, 0, 0, 2, 3), (9, 3, 0, 2, 3, 1),
            (9, 3, 0, 0, 4, 3), (9, 3, 0, 0, 3, 4),
        ] {
            assert_eq!(htr_frame_quality(y, len, 3, 3, stride, left, top, right, bottom, &mut out), HTR_ERR_SIZE);
        }
        assert_eq!(htr_frame_quality(null(), 9, 3, 3, 3, 0, 0, 3, 3, &mut out), HTR_ERR_NULL);
        assert_eq!(htr_frame_quality(y, 9, 3, 3, 3, 0, 0, 3, 3, null_mut()), HTR_ERR_NULL);
        let misaligned = std::ptr::addr_of_mut!(out).cast::<u8>().add(1).cast();
        assert_eq!(htr_frame_quality(y, 9, 3, 3, 3, 0, 0, 3, 3, misaligned), HTR_ERR_ALIGN);
    }
    assert_eq!((out.mean_y, out.laplacian_variance), (-1.0, -2.0));
}
