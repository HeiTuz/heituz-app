use super::*;
use crate::ffi::{FACE_POINTS, HtrFaceCrop, KIND_FACE, KIND_SEGMENTATION, HTR_ERR_LANDMARKS, MAX_MASK_SIDE};

const SMALL_W: u32 = 8;
const SMALL_H: u32 = 8;
const RGBA: usize = (SMALL_W * SMALL_H * 4) as usize;

/// The detection the tests reuse: one centered face plus a small segmentation and one crop.
struct Fixture {
    _faces: Vec<f64>,
    _mask: Vec<f32>,
    _crop_mask: Vec<f32>,
    crop: HtrFaceCrop,
    det: HtrDetection,
}

fn fixture() -> Fixture {
    // 퇴화 얼굴(전부 같은 점)은 폭 계산이 0이 되니 폭 끝점 둘만 벌린다. 시험 코드에도
    // 플랫폼 삼각함수를 쓰지 않는다(tests/js_math.rs의 원문 검사 대상).
    let mut faces = vec![0.5f64; FACE_POINTS as usize * 2];
    let ends = crate::skin::mask::topology_width_ends();
    faces[ends[0] * 2] = 0.4;
    faces[ends[1] * 2] = 0.6;
    let mask = vec![0.5f32; 6 * 8 * 8];
    let crop_mask = vec![0.5f32; 6 * 4 * 4];
    let crop = HtrFaceCrop {
        face_index: 0,
        left: 0.25,
        top: 0.25,
        width: 0.5,
        height: 0.5,
        mask_w: 4,
        mask_h: 4,
        reserved: 0,
        mask: crop_mask.as_ptr(),
    };
    let det = HtrDetection {
        original_w: 160,
        original_h: 320,
        input_w: SMALL_W,
        input_h: SMALL_H,
        kinds: KIND_FACE | KIND_SEGMENTATION,
        face_count: 1,
        face_points: FACE_POINTS,
        pose_count: 0,
        pose_points: 33,
        mask_w: 8,
        mask_h: 8,
        crop_count: 1,
        faces: faces.as_ptr(),
        poses: std::ptr::null(),
        mask: mask.as_ptr(),
        crops: &crop,
    };
    Fixture { _faces: faces, _mask: mask, _crop_mask: crop_mask, crop, det }
}

#[test]
fn without_detection() {
    let small = vec![128u8; RGBA];
    let mut out = vec![0u8; RGBA * 3];
    let mut info = HtrSkinInfo::default();
    let code = unsafe {
        htr_build_skin_base(
            std::ptr::null(),
            small.as_ptr(),
            RGBA,
            SMALL_W,
            SMALL_H,
            0,
            0,
            out.as_mut_ptr(),
            out.len(),
            &mut info,
        )
    };
    assert_eq!(code, 0);
    assert!(info.mean.iter().all(|v| (0.0..=1.0).contains(v)));
    assert_eq!(info.face_width, 0.0);
    assert_eq!(info.mouth_open, 0.0);
}

#[test]
fn with_detection_and_crop() {
    let mut fix = fixture();
    fix.det.crops = &fix.crop;
    let small = vec![200u8; RGBA];
    let mut out = vec![0u8; RGBA * 3];
    let mut info = HtrSkinInfo::default();
    let code = unsafe {
        htr_build_skin_base(
            &fix.det, small.as_ptr(), RGBA, SMALL_W, SMALL_H, 0, 0,
            out.as_mut_ptr(), out.len(), &mut info,
        )
    };
    assert_eq!(code, 0);
    assert!(info.face_width > 0.0, "the selected face sets the width");
    assert!((0.0..=1.0).contains(&info.mouth_open));
    assert!(info.mean.iter().all(|v| (0.0..=1.0).contains(v)));
}

#[test]
fn scope_all_runs_too() {
    let mut fix = fixture();
    fix.det.crops = &fix.crop;
    let small = vec![10u8; RGBA];
    let mut out = vec![0u8; RGBA * 3];
    let mut info = HtrSkinInfo::default();
    let code = unsafe {
        htr_build_skin_base(
            &fix.det, small.as_ptr(), RGBA, SMALL_W, SMALL_H, 0, 1,
            out.as_mut_ptr(), out.len(), &mut info,
        )
    };
    assert_eq!(code, 0);
}

#[test]
fn null_inputs() {
    let small = vec![0u8; RGBA];
    let mut out = vec![0u8; RGBA * 3];
    let mut info = HtrSkinInfo::default();
    let out_len = out.len();
    let call = |small_ptr: *const u8, out_ptr: *mut u8, info_ptr: *mut HtrSkinInfo| unsafe {
        htr_build_skin_base(std::ptr::null(), small_ptr, RGBA, SMALL_W, SMALL_H, 0, 0, out_ptr, out_len, info_ptr)
    };
    assert_eq!(call(std::ptr::null(), out.as_mut_ptr(), &mut info), HTR_ERR_NULL);
    assert_eq!(call(small.as_ptr(), std::ptr::null_mut(), &mut info), HTR_ERR_NULL);
    assert_eq!(call(small.as_ptr(), out.as_mut_ptr(), std::ptr::null_mut()), HTR_ERR_NULL);
}

#[test]
fn wrong_lengths() {
    let fix = fixture();
    let small = vec![0u8; RGBA];
    let mut out = vec![0u8; RGBA * 3];
    let mut info = HtrSkinInfo::default();
    let code = unsafe {
        htr_build_skin_base(&fix.det, small.as_ptr(), RGBA - 1, SMALL_W, SMALL_H, 0, 0, out.as_mut_ptr(), out.len(), &mut info)
    };
    assert_eq!(code, HTR_ERR_SIZE);
    let code = unsafe {
        htr_build_skin_base(&fix.det, small.as_ptr(), RGBA, SMALL_W, SMALL_H, 0, 0, out.as_mut_ptr(), out.len() - 1, &mut info)
    };
    assert_eq!(code, HTR_ERR_SIZE);
}

#[test]
fn zero_and_oversized_dims() {
    let small = vec![0u8; RGBA];
    let mut out = vec![0u8; RGBA * 3];
    let mut info = HtrSkinInfo::default();
    let out_len = out.len();
    let mut call = |w: u32, h: u32, len: usize| unsafe {
        htr_build_skin_base(std::ptr::null(), small.as_ptr(), len, w, h, 0, 0, out.as_mut_ptr(), out_len, &mut info)
    };
    assert_eq!(call(0, SMALL_H, RGBA), HTR_ERR_SIZE);
    // the pixel cap (the face grid limit) fires before anything is read
    assert_eq!(call(MAX_MASK_SIDE, MAX_MASK_SIDE, (MAX_MASK_SIDE * MAX_MASK_SIDE * 4) as usize), HTR_ERR_SIZE);
    // overflow of w * h cannot panic either
    assert_eq!(call(u32::MAX, u32::MAX, usize::MAX), HTR_ERR_SIZE);
}

#[test]
fn alias_rejected() {
    let small = vec![0u8; RGBA * 4];
    let mut info = HtrSkinInfo::default();
    let code = unsafe {
        htr_build_skin_base(
            std::ptr::null(),
            small.as_ptr(),
            RGBA,
            SMALL_W,
            SMALL_H,
            0,
            0,
            // the out masks start inside the input's range
            small.as_ptr().add(1) as *mut u8,
            RGBA * 3,
            &mut info,
        )
    };
    assert_eq!(code, HTR_ERR_SIZE);
}

#[test]
fn info_overlapping_input_rejected() {
    let small = vec![0u8; RGBA * 4];
    let mut out = vec![0u8; RGBA * 3];
    // out_info sits inside small_rgba's range at an 8-byte aligned offset: the boundary's
    // out_info default write would clobber the input before the analysis reads it.
    let info_ptr = unsafe { small.as_ptr().add(8) } as *mut HtrSkinInfo;
    let code = unsafe {
        htr_build_skin_base(
            std::ptr::null(),
            small.as_ptr(),
            RGBA,
            SMALL_W,
            SMALL_H,
            0,
            0,
            out.as_mut_ptr(),
            out.len(),
            info_ptr,
        )
    };
    assert_eq!(code, HTR_ERR_SIZE);
}

#[test]
fn degenerate_crop_rects_rejected() {
    let small = vec![0u8; RGBA];
    let mut out = vec![0u8; RGBA * 3];
    let mut info = HtrSkinInfo::default();
    // The crop sampler divides by the rect's extent, so each of these would poison the masks.
    for (label, left, top, width, height) in [
        ("nan width", 0.25, 0.25, f32::NAN, 0.5),
        ("zero width", 0.25, 0.25, 0.0, 0.5),
        ("negative height", 0.25, 0.25, 0.5, -0.5),
        ("infinite height", 0.25, 0.25, 0.5, f32::INFINITY),
        ("nan left", f32::NAN, 0.25, 0.5, 0.5),
    ] {
        let mut fix = fixture();
        fix.det.crops = &fix.crop;
        fix.crop.left = left;
        fix.crop.top = top;
        fix.crop.width = width;
        fix.crop.height = height;
        let code = unsafe {
            htr_build_skin_base(
                &fix.det,
                small.as_ptr(),
                RGBA,
                SMALL_W,
                SMALL_H,
                0,
                0,
                out.as_mut_ptr(),
                out.len(),
                &mut info,
            )
        };
        assert_eq!(code, HTR_ERR_SIZE, "{label}");
        // A detection error leaves the zeroed default behind.
        assert_eq!(info, HtrSkinInfo::default(), "{label}");
    }
}

#[test]
fn misaligned_rejected() {
    let small = vec![0u8; RGBA];
    let mut out = vec![0u8; RGBA * 3 + 8];
    let info_buf = vec![0u8; 56];
    let fix = fixture();
    // out_info at a 4-byte offset is not 8-byte aligned
    let code = unsafe {
        htr_build_skin_base(&fix.det, small.as_ptr(), RGBA, SMALL_W, SMALL_H, 0, 0, out.as_mut_ptr(), out.len(), info_buf.as_ptr().add(4) as *mut HtrSkinInfo)
    };
    assert_eq!(code, HTR_ERR_ALIGN);
    // an unaligned detection is an alignment error too
    let det_bytes = vec![0u8; 160];
    let det_ptr = unsafe { det_bytes.as_ptr().add(4) } as *const HtrDetection;
    let mut info = HtrSkinInfo::default();
    let code = unsafe {
        htr_build_skin_base(det_ptr, small.as_ptr(), RGBA, SMALL_W, SMALL_H, 0, 0, out.as_mut_ptr(), out.len(), &mut info)
    };
    assert_eq!(code, HTR_ERR_ALIGN);
}

#[test]
fn detection_contracts_still_apply() {
    let mut fix = fixture();
    fix.det.crops = &fix.crop;
    let small = vec![0u8; RGBA];
    let mut out = vec![0u8; RGBA * 3];
    let mut info = HtrSkinInfo::default();
    // wrong face point count
    fix.det.face_points = 468;
    let code = unsafe {
        htr_build_skin_base(&fix.det, small.as_ptr(), RGBA, SMALL_W, SMALL_H, 0, 0, out.as_mut_ptr(), out.len(), &mut info)
    };
    assert_eq!(code, HTR_ERR_LANDMARKS);
    // a crop without the face and segmentation bits
    let mut fix = fixture();
    fix.det.crops = &fix.crop;
    fix.det.kinds = KIND_FACE;
    let code = unsafe {
        htr_build_skin_base(&fix.det, small.as_ptr(), RGBA, SMALL_W, SMALL_H, 0, 0, out.as_mut_ptr(), out.len(), &mut info)
    };
    assert_eq!(code, HTR_ERR_SIZE);
}

#[test]
fn selected_past_the_faces_still_runs() {
    let mut fix = fixture();
    fix.det.crops = &fix.crop;
    let small = vec![0u8; RGBA];
    let mut out = vec![0u8; RGBA * 3];
    let mut info = HtrSkinInfo::default();
    let code = unsafe {
        htr_build_skin_base(&fix.det, small.as_ptr(), RGBA, SMALL_W, SMALL_H, 5, 0, out.as_mut_ptr(), out.len(), &mut info)
    };
    assert_eq!(code, 0);
}
