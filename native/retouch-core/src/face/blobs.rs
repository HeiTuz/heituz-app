//! F7: fitted face feature blobs (featureBlobs.ts and featureBlobGeometry.ts).
use crate::body::blob_geometry::{kernel, Fitted, Frame};
use crate::body::fold::fold_free_scale;
use crate::face::recipe::{key_index, Side};
use crate::face::route::{feature_keys, uses_feature_blobs};
use crate::face::weights::{sample_weight, WeightGrid};
use crate::face::FaceFrame;
use crate::js::{js_hypot, js_max, js_min};
use crate::tables::generated::{
    Value, FACE_BLOB_SPECS, FACE_BLOB_SPECS_V4, MEDIAPIPE_478, REFERENCE_FEATURE_BLOBS, REFERENCE_FEATURE_BLOBS_V4,
};

pub const PORTED: bool = true;
const MIN_JACOBIAN: f64 = 0.25;
const MAX_COEFFICIENT: f64 = 0.36;
const IRIS_GUARD: f64 = 0.6;
const IRIS_FEATHER: f64 = 1.5;

struct Axes {
    h: f64,
    e: [f64; 2],
    ev: [f64; 2],
}

struct Placed {
    frame: Frame,
    blob: Fitted,
    scale: f64,
}

fn landmark(points: &[[f64; 2]], index: &Value) -> Option<[f64; 2]> {
    points.get(index.num() as usize).copied()
}

fn read_axes(points: &[[f64; 2]], ends: [usize; 2]) -> Option<Axes> {
    let (a, b) = (points.get(ends[0])?, points.get(ends[1])?);
    let outer = MEDIAPIPE_478.get("eyeOuter").unwrap().items();
    let inner = MEDIAPIPE_478.get("eyeInner").unwrap().items();
    let mid = |side: usize| {
        let p = landmark(points, &outer[side])?;
        let q = landmark(points, &inner[side])?;
        Some([(p[0] + q[0]) / 2.0, (p[1] + q[1]) / 2.0])
    };
    let (right, left) = (mid(0)?, mid(1)?);
    let h = js_hypot(b[0] - a[0], b[1] - a[1]);
    let length = js_hypot(left[0] - right[0], left[1] - right[1]);
    if !(h > 1.0 && length > 1.0) {
        return None;
    }
    let e = [(left[0] - right[0]) / length, (left[1] - right[1]) / length];
    Some(Axes { h, e, ev: [-e[1], e[0]] })
}

fn read_blob(value: &Value) -> Fitted {
    let t = value.get("t").unwrap().items();
    let m = value.get("m").unwrap().items();
    Fitted {
        ou: value.get("ou").unwrap().num(),
        ov: value.get("ov").unwrap().num(),
        r: value.get("r").unwrap().num(),
        t: std::array::from_fn(|i| t[i].num()),
        m: std::array::from_fn(|i| js_max(-MAX_COEFFICIENT, js_min(MAX_COEFFICIENT, m[i].num()))),
    }
}

fn place(points: &[[f64; 2]], axes: &Axes, spec: &Value, blob: Fitted, side: usize) -> Option<Frame> {
    let Axes { h, e, ev } = *axes;
    let (base, eu) = if let Some(center) = spec.get("center") {
        if side == 0 {
            return None;
        }
        (landmark(points, center)?, e)
    } else {
        let pair = spec.get("pair").unwrap().items();
        let bases = [landmark(points, &pair[0])?, landmark(points, &pair[1])?];
        (bases[side], if side == 0 { [-e[0], -e[1]] } else { e })
    };
    Some(Frame {
        cx: base[0] + h * (blob.ou * eu[0] + blob.ov * ev[0]),
        cy: base[1] + h * (blob.ou * eu[1] + blob.ov * ev[1]),
        h,
        eu,
        ev,
    })
}

fn place_key(frame: &FaceFrame<'_>, points: &[[f64; 2]], axes: &Axes, key: &str, version: f64) -> Vec<Placed> {
    let (specs, fits) = if version >= 4.0 && FACE_BLOB_SPECS_V4.get(key).is_some() {
        (&FACE_BLOB_SPECS_V4, &REFERENCE_FEATURE_BLOBS_V4)
    } else {
        (&FACE_BLOB_SPECS, &REFERENCE_FEATURE_BLOBS)
    };
    let mut placed = Vec::new();
    // Photo left is the person's right. Preserve that side's insertion order.
    for (side, person_side) in [Side::Right, Side::Left].into_iter().enumerate() {
        let value = frame.face.value(key_index(key), person_side) / 100.0;
        if value == 0.0 || !uses_feature_blobs(frame.face, key, value) {
            continue;
        }
        let specs = specs.get(key).unwrap().get("blobs").unwrap().items();
        let blobs = fits.get(key).unwrap().get(if value < 0.0 { "negative" } else { "positive" }).unwrap().items();
        for (i, value_blob) in blobs.iter().enumerate() {
            let blob = read_blob(value_blob);
            if let Some(frame) = place(points, axes, &specs[i], blob, side) {
                placed.push(Placed { frame, blob, scale: value.abs() });
            }
        }
    }
    placed
}

fn read_irises(points: &[[f64; 2]]) -> Vec<([f64; 2], f64)> {
    let centers = MEDIAPIPE_478.get("iris").unwrap().items();
    let rings = MEDIAPIPE_478.get("irisRing").unwrap().items();
    if landmark(points, &rings[1].items()[3]).is_none() {
        return Vec::new();
    }
    centers.iter().zip(rings).map(|(center, ring)| {
        let c = landmark(points, center).unwrap();
        let ring = ring.items();
        let mut radius = 0.0;
        for index in ring {
            let p = landmark(points, index).unwrap();
            radius += js_hypot(p[0] - c[0], p[1] - c[1]);
        }
        (c, radius / ring.len() as f64)
    }).collect()
}

fn move_at(placed: &[Placed], irises: &[([f64; 2], f64)], [sx, sy]: [f64; 2]) -> [f64; 2] {
    let mut keep = 1.0;
    for &([cx, cy], r) in irises {
        let t = js_max(0.0, js_min(1.0, (js_hypot(sx - cx, sy - cy) / r - IRIS_GUARD) / (IRIS_GUARD * (IRIS_FEATHER - 1.0))));
        keep *= t * t * (3.0 - 2.0 * t);
    }
    let (mut dx, mut dy) = (0.0, 0.0);
    if keep == 0.0 {
        return [dx, dy];
    }
    for Placed { frame, blob, scale } in placed {
        let reach = blob.r * frame.h;
        let (ox, oy) = (sx - frame.cx, sy - frame.cy);
        if ox > reach || ox < -reach || oy > reach || oy < -reach {
            continue;
        }
        let u = (ox * frame.eu[0] + oy * frame.eu[1]) / frame.h;
        let v = (ox * frame.ev[0] + oy * frame.ev[1]) / frame.h;
        let w = kernel(js_hypot(u, v) / blob.r) * scale * keep;
        if w == 0.0 {
            continue;
        }
        let [m0, m1, m2, m3] = blob.m;
        let du = w * (blob.t[0] + m0 * u + m1 * v);
        let dv = w * (blob.t[1] + m2 * u + m3 * v);
        dx += frame.h * (du * frame.eu[0] + dv * frame.ev[0]);
        dy += frame.h * (du * frame.eu[1] + dv * frame.ev[1]);
    }
    [dx, dy]
}

fn fill_delta(delta: &mut [f64], data: &[f32], image: [f64; 2], person: &WeightGrid, placed: &[Placed], irises: &[([f64; 2], f64)]) {
    for (out, cell) in delta.chunks_exact_mut(2).zip(data.chunks_exact(2)) {
        let (x, y) = (cell[0] as f64, cell[1] as f64);
        let [dx, dy] = move_at(placed, irises, [x * image[0], y * image[1]]);
        if dx == 0.0 && dy == 0.0 {
            out.copy_from_slice(&[0.0, 0.0]);
        } else {
            let weight = sample_weight(person, x, y);
            // The shared fold guard reads f64. Round at the TypeScript Float32Array write first.
            out.copy_from_slice(&[(dx * weight) as f32 as f64, (dy * weight) as f32 as f64]);
        }
    }
}

pub fn apply(data: &mut [f32], frame: &FaceFrame<'_>) {
    let version = frame.face.feature_version.unwrap_or(0.0);
    if version < 2.0 {
        return;
    }
    let size = [frame.width, frame.height];
    let image = [frame.detection.original_w as f64, frame.detection.original_h as f64];
    let points: Vec<_> = frame.points.iter().map(|p| [p[0] * image[0], p[1] * image[1]]).collect();
    let Some(axes) = read_axes(&points, frame.topo.width_ends) else { return };
    let placed: Vec<_> = feature_keys().into_iter().filter_map(|key| {
        let blobs = place_key(frame, &points, &axes, key, version);
        (!blobs.is_empty()).then_some((key, blobs))
    }).collect();
    if placed.is_empty() {
        return;
    }

    let irises = read_irises(&points);
    let mut delta = vec![0.0; data.len()];
    let mut total = vec![0.0; data.len()];
    for (key, blobs) in placed {
        let rigid = if matches!(key, "eyeHeight" | "eyeWidth") { irises.as_slice() } else { &[] };
        fill_delta(&mut delta, data, image, frame.person, &blobs, rigid);
        let scale = fold_free_scale(data, &delta, size, image, MIN_JACOBIAN);
        for (sum, &move_px) in total.iter_mut().zip(&delta) {
            *sum = (*sum + scale * move_px) as f32 as f64;
        }
    }

    let scale = fold_free_scale(data, &total, size, image, MIN_JACOBIAN);
    for (cell, move_px) in data.chunks_exact_mut(2).zip(total.chunks_exact(2)) {
        if move_px == [0.0, 0.0] {
            continue;
        }
        for axis in 0..2 {
            cell[axis] = js_max(0.0, js_min(1.0, cell[axis] as f64 + scale * move_px[axis] / image[axis])) as f32;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::read_axes;

    #[test]
    fn face_width_and_eye_midpoint_distance_must_each_exceed_one_pixel() {
        let ends = [234, 454];
        for (width, eye_distance, accepted) in [
            (0.5, 2.0, false),
            (1.0, 2.0, false),
            (2.0, 0.5, false),
            (2.0, 1.0, false),
            (2.0, 2.0, true),
        ] {
            let mut points = [[0.0; 2]; 478];
            points[454] = [width, 0.0];
            // The photo-right eye has corner x coordinates d ± 0.25, so its midpoint is d.
            points[263] = [eye_distance + 0.25, 0.0];
            points[362] = [eye_distance - 0.25, 0.0];
            assert_eq!(
                read_axes(&points, ends).is_some(),
                accepted,
                "width={width}, eye distance={eye_distance}"
            );
        }
    }
}
