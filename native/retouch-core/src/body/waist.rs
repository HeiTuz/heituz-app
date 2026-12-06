//! W5, waist width: `applyWaistContour` from waistContour.ts (`waistContourLeft`, `waistContourRight`). Expressions keep the
//! TypeScript order (`a * b * c` is `(a * b) * c`); the map is f32, read `as f64` and stored `as f32`. The mask is f32 and every
//! comparison reads it `as f64` against the f64 literal, as JavaScript does (f32 0.45 is below 0.45). `Math.round` is `js_round`,
//! `** 2` is `x * x`, `Math.min`/`Math.max` are the `js_*` ones.
//! Not ported: `waistContourAvailable` (the panel's availability test stays in TypeScript, plan 3.5). `waistContourLinked` only
//! links the two sliders in the panel and `normalizeBody` derives it, so it moves nothing here.

use crate::detection::{Detection, Point, Segmentation};
use crate::js::{js_max, js_min, js_round};
use crate::recipe::Body;

/// bodyJoints.ts `mediapipeBodyJoints`: MediaPipe lists the person on the photo's left first.
const LEFT_SHOULDER: usize = 11;
const RIGHT_SHOULDER: usize = 12;
const LEFT_HIP: usize = 23;
const RIGHT_HIP: usize = 24;
/// SEGMENT_CLASSES indices (detectTypes.ts).
const BODY_SKIN: usize = 2;
const CLOTHES: usize = 4;
const VISIBILITY_MIN: f64 = 0.6;
/// A mask cell counts as person at this confidence on the centre line, and as still inside the row at the lower one.
const CENTER_MIN: f64 = 0.6;
const SPAN_MIN: f64 = 0.45;

/// `WaistFrame`: the bulge's centre, the edge the contour is anchored to on each side, its radii and its gain.
struct Frame {
    cx: f64,
    cy: f64,
    left: f64,
    right: f64,
    rx: f64,
    ry: f64,
    gain: f64,
}

/// `visible`: inside the open unit square, with a finite visibility of at least 0.6 (an `undefined` one is not finite).
fn visible(point: Option<&Point>) -> Option<&Point> {
    point.filter(|p| {
        p.x.is_finite() && p.y.is_finite() && p.x > 0.0 && p.x < 1.0 && p.y > 0.0 && p.y < 1.0 && p.visibility.is_some_and(|v| v.is_finite() && v >= VISIBILITY_MIN)
    })
}

/// `centerPlane`: clothes if it is sure at the cell, else body skin; `None` when that plane is not sure there either.
fn center_plane<'a>(mask: &Segmentation<'a>, row: usize, center: usize) -> Option<&'a [f32]> {
    let at = row * mask.width + center;
    let plane = if mask.plane(CLOTHES)[at] as f64 >= CENTER_MIN { mask.plane(CLOTHES) } else { mask.plane(BODY_SKIN) };
    (plane[at] as f64 >= CENTER_MIN).then_some(plane)
}

/// `rowSpan`: how far the plane stays at 0.45 or more on both sides of the centre cell; `None` when it reaches the mask edge or
/// the span is under a quarter or over one and a half torso widths.
fn row_span(plane: &[f32], width: usize, row: usize, center: usize, torso_width: f64) -> Option<(f64, f64)> {
    let cell = |column: usize| plane[row * width + column] as f64;
    let (mut left, mut right) = (center, center);
    while left > 0 && cell(left - 1) >= SPAN_MIN {
        left -= 1;
    }
    while right < width - 1 && cell(right + 1) >= SPAN_MIN {
        right += 1;
    }
    if left == 0 || right == width - 1 {
        return None;
    }
    let span = (right + 1 - left) as f64 / width as f64;
    if span < torso_width * 0.25 || span > torso_width * 1.5 {
        return None;
    }
    Some((left as f64 / width as f64, (right + 1) as f64 / width as f64))
}

/// `median`: the value at index `floor(n / 2)` of the ascending order (the upper one for an even count). The values are finite,
/// so the order is total and the sort's tie handling cannot show.
fn median(mut values: Vec<f64>) -> f64 {
    values.sort_by(|a, b| a.total_cmp(b));
    values[values.len() / 2]
}

/// The first plane (nearest to the waist row first, the row below before the row above) that is sure at the centre line.
fn find_plane<'a>(mask: &Segmentation<'a>, waist_row: i64, lo: i64, hi: i64, center: usize) -> Option<&'a [f32]> {
    for distance in 0..=(hi - lo) {
        for row in [waist_row + distance, waist_row - distance] {
            if row < lo || row > hi {
                continue;
            }
            if let Some(plane) = center_plane(mask, row as usize, center) {
                return Some(plane);
            }
        }
    }
    None
}

/// `torsoEdges`: the median left and right edge (as fractions of the width) of the person on the centre line, over the rows
/// around the waist row.
fn torso_edges(mask: &Segmentation, cx: f64, cy: f64, ry: f64, torso_width: f64) -> Option<(f64, f64)> {
    let (width, height) = (mask.width, mask.height);
    if width < 2 || height < 2 {
        return None;
    }
    let (width_f, height_f) = (width as f64, height as f64);
    let center = js_min(width_f - 1.0, (cx * width_f).floor()) as usize;
    let waist_row = js_min(height_f - 1.0, (cy * height_f).floor());
    let half_rows = js_max(1.0, js_round(ry * height_f * 0.6));
    let lo = js_max(0.0, waist_row - half_rows) as i64;
    let hi = js_min(height_f - 1.0, waist_row + half_rows) as i64;
    let plane = find_plane(mask, waist_row as i64, lo, hi, center)?;
    let (mut lefts, mut rights) = (Vec::new(), Vec::new());
    for row in lo as usize..=hi as usize {
        if !(plane[row * width + center] as f64 >= CENTER_MIN) {
            continue;
        }
        if let Some((left, right)) = row_span(plane, width, row, center, torso_width) {
            lefts.push(left);
            rights.push(right);
        }
    }
    if lefts.is_empty() {
        return None;
    }
    Some((median(lefts), median(rights)))
}

/// `waistFrame`: one person, at most one face, a mask, seen shoulders and hips, and a torso the mask agrees with. Version 1 draws
/// the bulge lower (0.66 of shoulder to hip, not 0.62) and shorter (0.22, not 0.24) and 5% weaker; the edges are still read at 0.62.
fn waist_frame(detection: Option<&Detection>, version1: bool) -> Option<Frame> {
    let detection = detection?;
    let [pose] = detection.poses.as_slice() else { return None };
    let mask = detection.segmentation.as_ref()?;
    if detection.faces.len() > 1 {
        return None;
    }
    let joint = |index: usize| visible(pose.get(index));
    let (a, b, c, d) = (joint(LEFT_SHOULDER)?, joint(RIGHT_SHOULDER)?, joint(LEFT_HIP)?, joint(RIGHT_HIP)?);
    let shoulder_y = (a.y + b.y) / 2.0;
    let hip_y = (c.y + d.y) / 2.0;
    let span = hip_y - shoulder_y;
    let torso_width = (a.x - b.x).abs();
    if span < 0.08 || torso_width < 0.06 || torso_width > 0.7 || (c.x - d.x).abs() < 0.035 {
        return None;
    }
    let cy = shoulder_y + span * 0.62;
    let cx = (a.x + b.x) * 0.19 + (c.x + d.x) * 0.31;
    let (left, right) = torso_edges(mask, cx, cy, span * 0.24, torso_width)?;
    if left >= cx || right <= cx {
        return None;
    }
    let frame = Frame { cx, cy, left, right, rx: torso_width * 0.35, ry: span * 0.24, gain: torso_width * 0.06 };
    Some(if version1 { Frame { cy: shoulder_y + span * 0.66, ry: span * 0.22, gain: torso_width * 0.057, ..frame } } else { frame })
}

/// `contribution`: the bulge's extra x shift at a sample on one side of the centre, 0 on the other side and outside the ellipse.
fn contribution(frame: &Frame, x: f64, y: f64, left_side: bool) -> f64 {
    let distance = if left_side { frame.cx - x } else { x - frame.cx };
    if distance <= 0.0 {
        return 0.0;
    }
    let anchor = if left_side { frame.left } else { frame.right };
    let radius = js_min(js_min(js_min(frame.rx, (anchor - frame.cx).abs()), anchor), 1.0 - anchor);
    let gain = js_min(frame.gain, radius * 0.2);
    let (u, v) = ((x - anchor) / radius, (y - frame.cy) / frame.ry);
    let r2 = u * u + v * v;
    if r2 >= 1.0 {
        return 0.0;
    }
    let rest = 1.0 - r2;
    gain * (rest * rest)
}

/// The slider as `applyWaistContour` reads it: a missing value is 0 (`?? 0`), a non-finite one is 0, the rest is clamped to -1..1.
fn amount(value: Option<f64>) -> f64 {
    match value {
        Some(value) if value.is_finite() => js_max(-1.0, js_min(1.0, value)),
        _ => 0.0,
    }
}

/// `bodyWidthActive` counts the raw (unclamped) values, so this is not `amount(..) != 0`.
pub fn waist_contour_active(body: &Body) -> bool {
    body.waist_contour_left.unwrap_or(0.0) != 0.0 || body.waist_contour_right.unwrap_or(0.0) != 0.0
}

/// `applyWaistContour`: `data` is the width * height * 2 map after the earlier lanes. Only x moves.
pub fn apply_waist_contour(data: &mut [f32], body: &Body, detection: Option<&Detection>) {
    let (l, r) = (amount(body.waist_contour_left), amount(body.waist_contour_right));
    if l == 0.0 && r == 0.0 {
        return;
    }
    let Some(frame) = waist_frame(detection, body.waist_contour_version == Some(1.0)) else { return };
    for cell in data.chunks_exact_mut(2) {
        let (x, y) = (cell[0] as f64, cell[1] as f64);
        let delta = l * contribution(&frame, x, y, true) - r * contribution(&frame, x, y, false);
        if delta != 0.0 {
            cell[0] = js_max(0.0, js_min(1.0, x + delta)) as f32;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SIZE: usize = 16;

    /// Class 2 (body skin) inside columns `from..to` of every row, the background elsewhere.
    fn mask_planes(from: usize, to: usize) -> Vec<f32> {
        let mut planes = vec![0.0; 6 * SIZE * SIZE];
        for row in 0..SIZE {
            for column in 0..SIZE {
                let class = if (from..to).contains(&column) { 2 } else { 0 };
                planes[class * SIZE * SIZE + row * SIZE + column] = 1.0;
            }
        }
        planes
    }

    fn pose() -> Vec<Point> {
        let mut points = vec![Point { x: 0.5, y: 0.5, visibility: Some(0.0) }; 33];
        for (index, x, y) in [(11, 0.65, 0.25), (12, 0.35, 0.25), (23, 0.6, 0.55), (24, 0.4, 0.55)] {
            points[index] = Point { x, y, visibility: Some(0.9) };
        }
        points
    }

    /// The identity map (64 x 64 cells) after the waist contour with the given sliders.
    fn drawn(detection: Option<&Detection>, left: f64, right: f64) -> Vec<f32> {
        let body = Body { waist_contour_left: Some(left), waist_contour_right: Some(right), ..Body::default() };
        let mut data: Vec<f32> = (0..64 * 64).flat_map(|i| [(i % 64) as f32 / 63.0, (i / 64) as f32 / 63.0]).collect();
        apply_waist_contour(&mut data, &body, detection);
        data
    }

    #[test]
    fn the_median_is_the_upper_middle_value() {
        assert_eq!(median(vec![3.0, 1.0, 2.0]), 2.0);
        assert_eq!(median(vec![4.0, 1.0, 3.0, 2.0]), 3.0);
        assert_eq!(median(vec![0.25]), 0.25);
    }

    #[test]
    fn the_span_is_bounded_by_the_torso_width_and_the_mask_edge() {
        let planes = mask_planes(4, 12);
        let skin = Segmentation::new(SIZE, SIZE, &planes).unwrap().plane(2);
        assert_eq!(row_span(skin, SIZE, 3, 8, 0.5), Some((0.25, 0.75)));
        // a span of 0.5 is over one and a half widths of 0.3, and under a quarter of 3.0; a span reaching column 0 is no span
        assert_eq!(row_span(skin, SIZE, 3, 8, 0.3), None);
        assert_eq!(row_span(skin, SIZE, 3, 8, 3.0), None);
        let touching = mask_planes(0, 12);
        assert_eq!(row_span(Segmentation::new(SIZE, SIZE, &touching).unwrap().plane(2), SIZE, 3, 8, 1.0), None);
    }

    #[test]
    fn mask_cells_compare_as_f64() {
        // f32 0.45 is 0.44999998...: below the f64 0.45, so the row stops one cell short of it; the next f32 up (0.45000002) passes.
        let mut planes = mask_planes(4, 12);
        let at = 2 * SIZE * SIZE + 3 * SIZE + 3;
        planes[at] = 0.45;
        let skin = |planes: &[f32]| Segmentation::new(SIZE, SIZE, planes).unwrap().plane(2).to_vec();
        assert_eq!(row_span(&skin(&planes), SIZE, 3, 8, 0.5), Some((0.25, 0.75)));
        planes[at] = f32::from_bits(0.45_f32.to_bits() + 1);
        assert_eq!(row_span(&skin(&planes), SIZE, 3, 8, 0.5), Some((0.1875, 0.75)));
    }

    #[test]
    fn the_bulge_needs_one_person_at_most_one_face_a_mask_and_seen_joints() {
        let planes = mask_planes(5, 11);
        let mask = Segmentation::new(SIZE, SIZE, &planes).unwrap();
        let base = Detection { poses: vec![pose()], segmentation: Some(mask), ..Detection::default() };
        let plain = drawn(Some(&base), 1.0, -1.0);
        let identity = drawn(None, 0.0, 0.0);
        assert_ne!(plain, identity);
        let mut hidden = pose();
        hidden[24].visibility = None;
        let none_of_these = [
            Detection { poses: vec![pose(), pose()], ..base.clone() },
            Detection { faces: vec![Vec::new(), Vec::new()], ..base.clone() },
            Detection { segmentation: None, ..base.clone() },
            Detection { poses: vec![hidden], ..base.clone() },
            Detection::default(),
        ];
        for detection in &none_of_these {
            assert_eq!(drawn(Some(detection), 1.0, -1.0), identity);
        }
        assert_eq!(drawn(None, 1.0, -1.0), identity);
        assert_eq!(drawn(Some(&Detection { faces: vec![Vec::new()], ..base }), 1.0, -1.0), plain);
    }

    #[test]
    fn a_missing_zero_or_non_finite_slider_draws_nothing_and_the_active_test_is_raw() {
        assert_eq!([amount(None), amount(Some(f64::NAN)), amount(Some(f64::INFINITY)), amount(Some(-3.0)), amount(Some(0.5))], [0.0, 0.0, 0.0, -1.0, 0.5]);
        let body = |left, right| Body { waist_contour_left: left, waist_contour_right: right, ..Body::default() };
        assert!(!waist_contour_active(&body(None, Some(0.0))));
        assert!(waist_contour_active(&body(Some(1e-300), None)));
        assert!(waist_contour_active(&body(None, Some(-2.0))));
    }
}
