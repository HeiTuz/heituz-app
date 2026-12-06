//! W4, local body keys: `applyBodyBlobs` from bodyBlobs.ts (shoulder, trapezius, neck width, chest, pelvis, arm, and thigh and
//! shank when `legWidthVersion` is 1). Expressions keep the TypeScript order (`a * b * c` is `(a * b) * c`); the map is f32, read
//! `as f64` and stored `as f32`, the move field `delta` is f64 as the `Float64Array` it is. The fold guard is fold.rs.
//! Thigh and shank with another `legWidthVersion` belong to the old leg path of bodyWidth.ts, which is not ported: the recipe
//! reader refuses a non-zero value there, so `amount` here only ever sees them as 0.
//! The segmentation mask is not read by any of this (bodyBlobs.ts reads only the first pose and the image size).

use crate::body::blob_geometry::{blob_frame, fitted, kernel, specs, Fitted, Frame};
use crate::body::fold::fold_free_scale;
use crate::detection::{Detection, Point};
use crate::js::{js_hypot, js_max, js_min};
use crate::recipe::Body;
use crate::tables::generated::BODY_BLOB_MIN;

/// Overlapping blobs can push one cell both ways; the summed move is scaled down until the map keeps this much local area.
const MIN_JACOBIAN: f64 = 0.25;
/// The fitted hip move reads as a lump on loose clothes at full travel.
const PELVIS_GAIN: f64 = 0.55;
/// Thigh and shank are drawn here only with `legWidthVersion: 1`.
const LEG_KEYS: [&str; 2] = ["thigh", "shank"];

/// The recipe value of a blob key; `None` is TypeScript's `undefined` (a recipe from before the key existed).
fn slider(body: &Body, key: &str) -> Option<f64> {
    match key {
        "shoulder" => body.shoulder,
        "trapezius" => body.trapezius,
        "neckWidth" => body.neck_width,
        "chest" => body.chest,
        "pelvis" => body.pelvis,
        "arm" => body.arm,
        "thigh" => Some(body.thigh),
        "shank" => Some(body.shank),
        _ => panic!("unknown blob key {key}"),
    }
}

/// `amount`: the slider clamped to the key's range, 0 for a missing or non-finite value and for a leg key of the old leg path.
fn amount(body: &Body, key: &str, min: f64) -> f64 {
    if LEG_KEYS.contains(&key) && body.leg_width_version != Some(1.0) {
        return 0.0;
    }
    match slider(body, key) {
        Some(value) if value.is_finite() => js_max(min, js_min(1.0, value)),
        _ => 0.0,
    }
}

/// `BODY_BLOB_KEYS` in order with each key's lowest slider value (`BODY_BLOB_MIN`).
fn keys() -> impl Iterator<Item = (&'static str, f64)> {
    BODY_BLOB_MIN.entries().iter().map(|(key, min)| (*key, min.num()))
}

pub fn blobs_active(body: &Body) -> bool {
    keys().any(|(key, min)| amount(body, key, min) != 0.0)
}

/// One blob drawn on one side: its frame, fitted values, slider scale and the box (half side `reach`) outside which it is 0.
struct Placed {
    frame: Frame,
    blob: Fitted,
    scale: f64,
    reach: f64,
}

/// Every active blob of both sides, in `BODY_BLOB_KEYS` order, then blob order, then side -1, 1.
fn place(body: &Body, points: &[Point]) -> Vec<Placed> {
    let mut placed = Vec::new();
    for (key, min) in keys() {
        let value = amount(body, key, min);
        if value == 0.0 {
            continue;
        }
        let Some(blobs) = fitted(key, value < 0.0) else { continue };
        let gain = if key == "pelvis" { PELVIS_GAIN } else { 1.0 };
        let specs = specs(key);
        for (index, blob) in blobs.iter().enumerate() {
            for side in [-1.0, 1.0] {
                if let Some(frame) = blob_frame(points, &specs[index], side, blob.ou, blob.ov) {
                    let reach = blob.r * frame.h;
                    placed.push(Placed { frame, blob: *blob, scale: value.abs() * gain, reach });
                }
            }
        }
    }
    placed
}

/// The summed backward move of every blob at one source position (pixels).
fn move_at(placed: &[Placed], sx: f64, sy: f64) -> (f64, f64) {
    let (mut dx, mut dy) = (0.0_f64, 0.0_f64);
    for Placed { frame, blob, scale, reach } in placed {
        let (ox, oy) = (sx - frame.cx, sy - frame.cy);
        if ox > *reach || ox < -*reach || oy > *reach || oy < -*reach {
            continue;
        }
        let u = (ox * frame.eu[0] + oy * frame.eu[1]) / frame.h;
        let v = (ox * frame.ev[0] + oy * frame.ev[1]) / frame.h;
        let w = kernel(js_hypot(u, v) / blob.r) * scale;
        if w == 0.0 {
            continue;
        }
        let du = w * (blob.t[0] + blob.m[0] * u + blob.m[1] * v);
        let dv = w * (blob.t[1] + blob.m[2] * u + blob.m[3] * v);
        dx += frame.h * (du * frame.eu[0] + dv * frame.ev[0]);
        dy += frame.h * (du * frame.eu[1] + dv * frame.ev[1]);
    }
    (dx, dy)
}

/// `applyBodyBlobs`: adds every active blob to the backward map `data` (`width * height * 2`), evaluated at each cell's current
/// source position, scaled by the fold guard. Nothing moves without a first pose or without a blob whose joints are seen.
pub fn apply_body_blobs(data: &mut [f32], width: usize, height: usize, body: &Body, detection: Option<&Detection>) {
    let Some(detection) = detection else { return };
    let Some(pose) = detection.poses.first() else { return };
    if !blobs_active(body) {
        return;
    }
    let (w, h) = (detection.original_w as f64, detection.original_h as f64);
    let points: Vec<Point> = pose.iter().map(|p| Point { x: p.x * w, y: p.y * h, visibility: p.visibility }).collect();
    let placed = place(body, &points);
    if placed.is_empty() {
        return;
    }
    let mut delta = vec![0.0_f64; width * height * 2];
    for i in 0..width * height {
        let (dx, dy) = move_at(&placed, data[i * 2] as f64 * w, data[i * 2 + 1] as f64 * h);
        delta[i * 2] = dx;
        delta[i * 2 + 1] = dy;
    }
    let fold = fold_free_scale(data, &delta, [width, height], [w, h], MIN_JACOBIAN);
    for i in 0..width * height {
        let (dx, dy) = (delta[i * 2], delta[i * 2 + 1]);
        if dx == 0.0 && dy == 0.0 {
            continue;
        }
        data[i * 2] = js_max(0.0, js_min(1.0, data[i * 2] as f64 + fold * dx / w)) as f32;
        data[i * 2 + 1] = js_max(0.0, js_min(1.0, data[i * 2 + 1] as f64 + fold * dy / h)) as f32;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn body(edit: impl FnOnce(&mut Body)) -> Body {
        let mut body = Body { neck: 0.2, waist: 0.5, feet: 0.9, ..Body::default() };
        edit(&mut body);
        body
    }

    #[test]
    fn amount_clamps_and_leg_keys_need_version_one() {
        let chest = body(|b| b.chest = Some(1.5));
        assert_eq!((amount(&chest, "chest", -1.0), amount(&body(|b| b.arm = Some(-2.0)), "arm", -1.0)), (1.0, -1.0));
        // a unipolar key has no negative end, and a missing value is 0
        assert_eq!(amount(&body(|b| b.shoulder = Some(-0.5)), "shoulder", 0.0), 0.0);
        assert_eq!(amount(&body(|_| {}), "pelvis", 0.0), 0.0);
        let thigh = |version| body(|b| (b.thigh, b.leg_width_version) = (0.5, version));
        assert_eq!(amount(&thigh(Some(1.0)), "thigh", -1.0), 0.5);
        for version in [None, Some(2.0), Some(0.0)] {
            assert_eq!(amount(&thigh(version), "thigh", -1.0), 0.0);
        }
        assert!(blobs_active(&thigh(Some(1.0))) && !blobs_active(&thigh(None)) && !blobs_active(&body(|_| {})));
    }

    /// The guard has nothing to scale without a first pose or a seen shoulder pair: the map is left as it was.
    #[test]
    fn nothing_moves_without_a_seen_pose() {
        let identity: Vec<f32> = (0..64).flat_map(|i| [((i % 8) as f32 + 0.5) / 8.0, ((i / 8) as f32 + 0.5) / 8.0]).collect();
        let chest = body(|b| b.chest = Some(1.0));
        let hidden = vec![Point { x: 0.5, y: 0.5, visibility: Some(0.1) }; 33];
        for detection in [None, Some(Detection::default()), Some(Detection { original_w: 800, original_h: 800, poses: vec![hidden], ..Detection::default() })] {
            let mut data = identity.clone();
            apply_body_blobs(&mut data, 8, 8, &chest, detection.as_ref());
            assert_eq!(data, identity);
        }
    }
}
