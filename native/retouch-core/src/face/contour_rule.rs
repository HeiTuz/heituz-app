//! Reference contour offsets, landmark protection and the delta-only fold guard.
pub const PORTED: bool = true;

use crate::js::{js_hypot, js_max, js_min, js_pow};
use crate::tables::generated::{Value, REFERENCE_CONTOUR_TEMPLATES};

use super::contour::{clamp_unit, face_contour, kernel, landmark_table, pixel, yaw_scale, Contour, Point, YawScale, COUNT};
use super::recipe::{key_index, Side};
use super::{route, weights::sample_weight, FaceFrame};

const PROTECT: Point = [0.035, 0.09];
const TEMPLE_PROTECT: Point = [0.02, 0.08];
const PIN: Point = [0.008, 0.03];
const MIN_JACOBIAN: f64 = 0.4;

struct Active {
    point: Point,
    offset: Point,
    radius: f64,
}

struct Group {
    points: Vec<Active>,
    still: Vec<Point>,
    free: bool,
    tight: bool,
}

fn response(version: f64, key: &str, value: f64) -> f64 {
    let magnitude = value.abs();
    if value < 0.0 {
        let gain = match key {
            "faceWidth" => Some(1.75),
            "jaw" => Some(1.15),
            "jawlineLength" => Some(1.25),
            "temple" => Some(1.38),
            _ => None,
        };
        if let Some(gain) = gain {
            return gain * magnitude;
        }
    }
    match (version >= 3.0, key) {
        (true, "jaw") => js_pow(magnitude, 1.74),
        (true, "faceWidth") => js_pow(magnitude, 1.83),
        _ => magnitude,
    }
}

fn offsets(values: &Value, i: usize, average: bool) -> f64 {
    let values = values.items();
    if !average {
        return values[i].num();
    }
    let mut sum = 0.0;
    let mut weight = 0.0;
    for (k, w) in [1.0, 2.0, 3.0, 2.0, 1.0].into_iter().enumerate() {
        if let Some(value) = values.get((i as isize + k as isize - 2) as usize) {
            sum += w * value.num();
            weight += w;
        }
    }
    sum / weight
}

fn pixels(frame: &FaceFrame<'_>, indices: &Value) -> Vec<Point> {
    indices.items().iter().map(|index| pixel(frame, index.num() as usize)).collect()
}

fn guard(points: &[Point], [x, y]: Point, edges: Point, width: f64) -> f64 {
    let nearest = points.iter().fold(f64::INFINITY, |d, p| js_min(d, js_hypot(x - p[0], y - p[1])));
    let [start, end] = edges.map(|edge| edge * width);
    let t = clamp_unit((nearest - start) / (end - start));
    t * t * (3.0 - 2.0 * t)
}

fn landmark_offset(key: &str, end: &Value, i: usize, plus: bool, amount: f64, contour: &Contour, yaw: &YawScale) -> Point {
    let average = if plus { key == "temple" } else { matches!(key, "jaw" | "faceWidth") };
    let along = offsets(end.get("normal").unwrap(), i, average);
    let across = offsets(end.get("tangent").unwrap(), i, average);
    let [nx, ny] = contour.normals[i];
    let [tx, ty] = contour.tangents[i];
    let mut vx = amount * (along * nx + across * tx);
    let mut vy = amount * (along * ny + across * ty);
    let [ax, ay] = yaw.axis;
    if !plus && key == "faceLift" {
        let ramp = js_max(0.0, 4.0 * i.min(COUNT - 1 - i) as f64 / ((COUNT - 1) as f64 / 2.0) - 3.0);
        let rise = amount * 0.00575 * ramp;
        vx -= rise * ay;
        vy += rise * ax;
    }
    let point = contour.points[i];
    let extra = (yaw.at(point) - 1.0) * (vx * ax + vy * ay);
    [vx + extra * ax, vy + extra * ay]
}

fn contour_groups(frame: &FaceFrame<'_>, version: f64, contour: &Contour, yaw: &YawScale) -> Vec<Group> {
    let mut groups = Vec::new();
    for (key, template) in REFERENCE_CONTOUR_TEMPLATES.entries() {
        let index = key_index(key);
        let sign = template.get("sign").unwrap().num();
        // Keep the first encountered end first, as in the reference's Map.
        let mut ends: Vec<(bool, Group)> = Vec::with_capacity(2);
        for i in 0..COUNT {
            let side = if i < COUNT / 2 { Side::Right } else { Side::Left };
            let slider = frame.face.value(index, side);
            let reference_value = sign * slider / 100.0;
            if reference_value == 0.0 || !route::uses_contour_rule(frame.face, key, slider) {
                continue;
            }
            let plus = reference_value > 0.0;
            let end = template.get(if plus { "plus" } else { "minus" }).unwrap();
            let amount = response(version, key, reference_value) * contour.width;
            let point = contour.points[i];
            let offset = landmark_offset(key, end, i, plus, amount, contour, yaw);
            if offset == [0.0; 2] {
                continue;
            }
            let slot = ends.iter().position(|(positive, _)| *positive == plus).unwrap_or_else(|| {
                let free = matches!(*key, "lowerSection" | "philtrum" | "jawlineLength" | "middleSection" | "headZoom") || (*key == "faceLift" && plus);
                ends.push((
                    plus,
                    Group {
                        points: Vec::new(),
                        still: pixels(frame, end.get("still").unwrap()),
                        free,
                        tight: *key == "temple" && version >= 4.0,
                    },
                ));
                ends.len() - 1
            });
            ends[slot].1.points.push(Active {
                point,
                offset,
                radius: end.get("radius").unwrap().num() * contour.width,
            });
        }
        groups.extend(ends.into_iter().map(|(_, group)| group));
    }
    groups
}

fn group_bounds(groups: &[Group]) -> [f64; 5] {
    let mut reach = f64::NEG_INFINITY;
    let mut left = f64::INFINITY;
    let mut right = f64::NEG_INFINITY;
    let mut top = f64::INFINITY;
    let mut bottom = f64::NEG_INFINITY;
    for p in groups.iter().flat_map(|group| &group.points) {
        reach = js_max(reach, p.radius);
        left = js_min(left, p.point[0]);
        right = js_max(right, p.point[0]);
        top = js_min(top, p.point[1]);
        bottom = js_max(bottom, p.point[1]);
    }
    [reach, left, right, top, bottom]
}

pub fn apply(data: &mut [f32], frame: &FaceFrame<'_>) {
    let version = frame.face.contour_version.unwrap_or(0.0);
    if version == 0.0 {
        return;
    }
    let Some(contour) = face_contour(frame) else { return };
    let yaw = yaw_scale(frame);
    let groups = contour_groups(frame, version, &contour, &yaw);
    if groups.is_empty() {
        return;
    }

    let [reach, left, right, top, bottom] = group_bounds(&groups);
    let eyes = pixels(frame, landmark_table("eyesAndBrows"));
    let nose_mouth = pixels(frame, landmark_table("noseAndMouth"));
    let w = frame.detection.original_w as f64;
    let h = frame.detection.original_h as f64;
    let mut delta = vec![0.0_f32; data.len()];
    for (cell, displacement) in data.chunks_exact(2).zip(delta.chunks_exact_mut(2)) {
        let x = f64::from(cell[0]) * w;
        let y = f64::from(cell[1]) * h;
        if x < left - reach || x > right + reach || y < top - reach || y > bottom + reach {
            continue;
        }
        displacement.copy_from_slice(&cell_delta(&groups, &eyes, &nose_mouth, [x, y], contour.width));
    }
    for (cell, displacement) in data.chunks_exact(2).zip(delta.chunks_exact_mut(2)) {
        if displacement == [0.0; 2] {
            continue;
        }
        let weight = sample_weight(frame.person, cell[0].into(), cell[1].into());
        for value in displacement {
            *value = (f64::from(*value) * weight) as f32;
        }
    }
    let scale = fold_free_scale(&delta, frame.width, frame.height, w / frame.width as f64, h / frame.height as f64);
    for (cell, displacement) in data.chunks_exact_mut(2).zip(delta.chunks_exact(2)) {
        let dx = f64::from(displacement[0]) * scale;
        let dy = f64::from(displacement[1]) * scale;
        if dx != 0.0 || dy != 0.0 {
            cell[0] = clamp_unit(f64::from(cell[0]) + dx / w) as f32;
            cell[1] = clamp_unit(f64::from(cell[1]) + dy / h) as f32;
        }
    }
}

fn cell_delta(groups: &[Group], eyes: &[Point], nose_mouth: &[Point], [x, y]: Point, width: f64) -> [f32; 2] {
    let mut offsets = [[[0.0; 2]; 2]; 2]; // eye halo, then nose/mouth freedom, then axis
    for group in groups {
        let mut sum = [0.0; 2];
        for p in &group.points {
            let weight = kernel(js_hypot(x - p.point[0], y - p.point[1]), p.radius);
            if weight != 0.0 {
                sum[0] += weight * p.offset[0];
                sum[1] += weight * p.offset[1];
            }
        }
        if sum == [0.0; 2] {
            continue;
        }
        let pin = if group.still.is_empty() {
            1.0
        } else {
            guard(&group.still, [x, y], PIN, width)
        };
        let slot = &mut offsets[group.tight as usize][group.free as usize];
        slot[0] += pin * sum[0];
        slot[1] += pin * sum[1];
    }
    if offsets == [[[0.0; 2]; 2]; 2] {
        return [0.0; 2];
    }
    let filtered = |[held, free]: [Point; 2], eye_edges: Point| {
        let eye = guard(eyes, [x, y], eye_edges, width);
        let mouth = if held == [0.0; 2] { 1.0 } else { guard(nose_mouth, [x, y], PROTECT, width) };
        [eye * (held[0] * mouth + free[0]), eye * (held[1] * mouth + free[1])]
    };
    let [mut dx, mut dy] = filtered(offsets[0], PROTECT);
    if offsets[1] != [[0.0; 2]; 2] {
        let [tx, ty] = filtered(offsets[1], TEMPLE_PROTECT);
        dx += tx;
        dy += ty;
    }
    [dx as f32, dy as f32]
}

fn min_jacobian(delta: &[f32], width: usize, height: usize, cell_x: f64, cell_y: f64, scale: f64) -> f64 {
    let mut lowest = f64::INFINITY;
    let v = |i| f64::from(delta[i]);
    for y in 0..height.saturating_sub(1) {
        for x in 0..width.saturating_sub(1) {
            let i = (y * width + x) * 2;
            let r = i + 2;
            let d = i + width * 2;
            let a = 1.0 + scale * (v(r) - v(i)) / cell_x;
            let b = scale * (v(d) - v(i)) / cell_y;
            let c = scale * (v(r + 1) - v(i + 1)) / cell_x;
            let e = 1.0 + scale * (v(d + 1) - v(i + 1)) / cell_y;
            lowest = js_min(lowest, a * e - b * c);
        }
    }
    lowest
}

fn fold_free_scale(delta: &[f32], width: usize, height: usize, cell_x: f64, cell_y: f64) -> f64 {
    let safe = |scale| min_jacobian(delta, width, height, cell_x, cell_y, scale) >= MIN_JACOBIAN;
    if safe(1.0) {
        return 1.0;
    }
    let (mut low, mut high) = (0.0, 1.0);
    for _ in 0..12 {
        let mid = (low + high) / 2.0;
        if safe(mid) {
            low = mid;
        } else {
            high = mid;
        }
    }
    low
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::detection::{Detection, Segmentation};
    use crate::face::{recipe::FaceRecipe, topology::Topology, weights::WeightGrid};

    #[test]
    fn powered_response_has_portable_fdlibm_bits() {
        // Each fdlibm result differs from Apple libm by one f64 ulp before the map's f32 store.
        assert_eq!(response(3.0, "jaw", 7.0 / 10_000.0).to_bits(), 0x3ecb_2ca7_a2bc_f68a);
        assert_eq!(response(3.0, "faceWidth", 4.0 / 10_000.0).to_bits(), 0x3ea4_4d15_3648_cd68);
    }

    #[test]
    fn fold_accepts_the_floor_at_full_scale_and_at_a_bisection_step() {
        // A 2×2 field with one horizontal slope. J = 1 - 3s/5 at first, then 1 - 6s/5.
        let mut delta = [0.0_f32; 8];
        delta[2] = -3.0;
        assert_eq!(fold_free_scale(&delta, 2, 2, 5.0, 1.0), 1.0);
        delta[2] = -6.0;
        assert_eq!(fold_free_scale(&delta, 2, 2, 5.0, 1.0), 0.5);
    }

    #[test]
    fn fold_subtracts_f32_samples_in_f64_before_comparing() {
        // Subtracting in f32 would round the slope back to -3 and return full scale.
        let mut delta = [0.0_f32; 8];
        delta[0] = f32::EPSILON / 4.0;
        delta[2] = -3.0;
        assert_eq!(fold_free_scale(&delta, 2, 2, 5.0, 1.0), 4095.0 / 4096.0);
    }

    fn contour_at_image_edge(x: f32, values: &[(&str, f64)], right_jaw: f64) -> u32 {
        let mut points = vec![[0.5, 0.75]; 478];
        for (k, i) in landmark_table("contourPath").items().iter().enumerate() {
            points[i.num() as usize] = [(4 + k) as f64 / 32.0, 0.0];
        }
        for i in [33, 133] { points[i][0] = 0.25; }
        for i in [263, 362] { points[i][0] = 0.75; }
        let mut face = FaceRecipe::blank(0);
        face.contour_version = Some(2.0);
        for (key, value) in values { face.values[key_index(key)] = *value; }
        face.right[key_index("jaw")] = Some(right_jaw);
        face.unlinked[key_index("jaw")] = true;
        let mask = Segmentation::new(1, 1, &[0.0, 0.0, 0.0, 1.0, 0.0, 0.0]).unwrap();
        let detection = Detection { original_w: 256, original_h: 256, segmentation: Some(mask), ..Detection::default() };
        let person = WeightGrid { left: 0.0, top: 0.0, cw: 1.0, ch: 1.0, nx: 1, ny: 1, w: vec![1.0] };
        let frame = FaceFrame {
            width: 1, height: 1, face: &face, detection: &detection, points: &points, mask,
            topo: Topology::mediapipe_478(), person: &person, face_width_px: 160.0,
        };
        let mut data = [x, 0.0];
        apply(&mut data, &frame);
        data[1].to_bits()
    }

    #[test]
    fn map_y_preserves_point_key_and_split_end_order_at_f32_ties() {
        // Same edge samples as retouch-golden-face-f6.test.ts. The starting y = 0 exposes the f32 tie in the final map.
        let point_order = [("jaw", -92.0), ("faceWidth", 48.0), ("cheekbone", -63.0), ("vShape", -92.00000086772862)];
        let key_order = [("jaw", 44.0), ("faceWidth", 44.00000806487219), ("cheekbone", -63.0)];
        let end_order = [("jaw", -92.0), ("faceWidth", 48.0), ("cheekbone", -63.0), ("vShape", -92.00000319542443)];
        assert_eq!(contour_at_image_edge(49.0 / 128.0, &point_order, 44.0), 0x3c43_0910);
        assert_eq!(contour_at_image_edge(49.0 / 128.0, &key_order, -92.0), 0x3c0a_216b);
        assert_eq!(contour_at_image_edge(53.0 / 128.0, &end_order, 61.0), 0x3c2e_8e3b);
    }
}
