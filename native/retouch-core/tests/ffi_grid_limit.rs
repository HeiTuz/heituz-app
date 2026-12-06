//! The F1b grid limit at the C ABI: the face size mesh builds its person support on a 128-column grid of f32 (one weight per
//! cell), and a grid over 1,048,576 floats must be refused with -8 ("grid_limit") before it allocates, leaving the info zeroed
//! and the caller's map buffer untouched. An ordinary face still composes (the boundary cases around the cap are unit tests of
//! the grid code, not of the entry point).
use std::ffi::CStr;
use std::ptr::null;

use retouch_core::face::topology::Topology;
use retouch_core::ffi::*;

const CELLS: usize = 256 * 512 * 2;
/// F1b: 128 columns * 8192 rows of one f32 each. The narrow face below needs more rows than that.
const GRID_LIMIT_FLOATS: usize = 1_048_576;
const GRID_COLUMNS: usize = 128;
/// The ABI value of the header's HTR_ERR_GRID_LIMIT; kept literal so the test reads the contract, not the constant's name.
const GRID_LIMIT_CODE: i32 = -8;

/// A face with only "faceSize" active routes to F4 ("faceSizeVersion" 2); the body map already contains a leg-length edit.
fn recipe(face_size: f64) -> Vec<u8> {
    let face_values = retouch_core::recipe::FACE_KEYS
        .iter()
        .map(|key| {
            let value = if *key == "faceSize" { face_size } else { 0.0 };
            format!(r#""{key}":{value:?}"#)
        })
        .collect::<Vec<_>>()
        .join(",");
    format!(
        r#"{{"body":{{"neck":0,"waist":0,"feet":0,"torso":0,"legs":1,"bodyWidth":0,"waistLeft":0,"waistRight":0,"thigh":0,"shank":0,"keepHeight":false,"manual":false}},"face":{{"selected":0,"faceSizeVersion":2,"values":{{{face_values}}},"right":{{}},"unlinked":[]}},"otherFaces":{{}}}}"#
    )
    .into_bytes()
}

struct Buffers {
    faces: Vec<f64>,
    mask: Vec<f32>,
}

fn detection(b: &Buffers) -> HtrDetection {
    HtrDetection {
        original_w: 1080,
        original_h: 1440,
        input_w: 540,
        input_h: 720,
        kinds: KIND_FACE | KIND_SEGMENTATION,
        face_count: 1,
        face_points: 478,
        pose_count: 0,
        pose_points: 0,
        mask_w: 8,
        mask_h: 8,
        crop_count: 0,
        faces: b.faces.as_ptr(),
        poses: null(),
        mask: b.mask.as_ptr(),
        crops: null(),
    }
}

/// The "round_face" of the size mesh unit tests with a variable half width: all 478 landmarks finite, the 36 "face_oval" ones on
/// an ellipse of the given half width and 0.2 half height. "rows_for" sees the mesh box aspect ratio, so a half width of 0.0025
/// gives 0.4 / 0.005 = 80 rows per column and 128 * 10,240 = 1,310,720 grid floats (the round 0.2 face gives 16,384).
fn oval_face(frame: [f64; 2], rx: f64) -> Vec<[f64; 2]> {
    let topo = Topology::mediapipe_478();
    let mut points = vec![frame; 478];
    for (n, &index) in topo.face_oval.iter().enumerate() {
        let angle = n as f64 / 36.0 * std::f64::consts::TAU;
        points[index] = [frame[0] + rx * retouch_core::js::js_cos(angle), frame[1] + 0.2 * retouch_core::js::js_sin(angle)];
    }
    points[10] = [frame[0], frame[1] - 0.2];
    points[151] = [frame[0], frame[1] - 0.18];
    points
}

fn buffers(points: &[[f64; 2]]) -> Buffers {
    Buffers { faces: points.concat(), mask: vec![0.5; 6 * 64] }
}

fn call(det: *const HtrDetection, json: &[u8], out: &mut [f32]) -> (i32, HtrWarpInfo) {
    let mut info = HtrWarpInfo { has_map: 9, ..Default::default() };
    let code = unsafe { htr_compose_warp(det, json.as_ptr(), json.len(), out.as_mut_ptr(), out.len(), &mut info) };
    (code, info)
}

/// A round face with an active "faceSize" and a person mask composes through the C entry; its person grid (128 columns * 128 rows)
/// sits far under the 1,048,576-float cap.
#[test]
fn a_round_face_with_an_active_face_size_composes() {
    assert!(GRID_COLUMNS * 128 <= GRID_LIMIT_FLOATS);
    let b = buffers(&oval_face([0.5, 0.5], 0.2));
    let det = detection(&b);
    let mut out = vec![7.5f32; CELLS];
    let (code, info) = call(&det, &recipe(100.0), &mut out);
    assert_eq!(code, HTR_OK);
    assert_eq!((info.has_map, info.width, info.height), (1, 256, 512));
    assert_eq!(info.relax_count, 0);
}

/// F1b regression: a valid but 80-times-taller-than-wide face asks for a person grid over the cap; the entry refuses with -8
/// (named "grid_limit") before allocating it, zeroes the info and leaves every sentinel float of the map buffer in place.
#[test]
fn a_grid_over_the_limit_refuses_with_grid_limit() {
    assert!(GRID_COLUMNS * 10_240 > GRID_LIMIT_FLOATS);
    let b = buffers(&oval_face([0.5, 0.5], 0.0025));
    let det = detection(&b);
    let mut out = vec![7.5f32; CELLS];
    let (code, info) = call(&det, &recipe(100.0), &mut out);
    assert_eq!(code, GRID_LIMIT_CODE);
    assert_eq!(info, HtrWarpInfo::default());
    assert!(out.iter().all(|cell| *cell == 7.5));
    let name = unsafe { CStr::from_ptr(htr_error_name(code)) };
    assert_eq!(name.to_bytes(), b"grid_limit");
}
