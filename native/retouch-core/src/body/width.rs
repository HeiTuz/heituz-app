//! W3, whole-body shape: `applyBodyWidth` from bodyWidth.ts on the `bodyWidthVersion` 2 path. Expressions keep the TypeScript
//! order (`a * b * c` is `(a * b) * c`); the map is f32, read `as f64` and stored `as f32`. `Math.sin`/`Math.cos` are the fdlibm
//! ones of `js`, so the shift can differ from V8 by an f64 ulp that the f32 store absorbs.
//! Not ported: the waist and leg regions (`limbs`, `regionWeight`, `personAt`). They draw only from `waistLeft`, `waistRight` or
//! the old leg path (`legWidthVersion` not 1 with `thigh`/`shank`), and the recipe reader refuses every non-zero value of those
//! (plan 3.5), so the region list is always empty here and the segmentation mask is never read.

use std::f64::consts::PI;

use crate::body::torso::{seen, smooth};
use crate::body::waist::waist_contour_active;
use crate::detection::{Detection, Point};
use crate::js::{js_cos, js_hypot, js_max, js_min, js_sin};
use crate::recipe::Body;

const EYE_L: usize = 33;
const EYE_R: usize = 263;
/// bodyWidth.ts SHAPE_*: the remap reaches 1.1 shoulder spans, peaks at 9.9% (narrowing) or 8.3% (widening) of the span, and the
/// axis follows the nose x by at most 10% of the span.
const SHAPE_REACH: f64 = 1.1;
const SHAPE_NARROW: f64 = 0.099;
const SHAPE_WIDE: f64 = 0.083;
const SHAPE_AXIS_SHIFT: f64 = 0.1;

/// The head circle: no shift inside `solid`, feathered out to `outer`.
#[derive(Clone, Copy)]
struct Head {
    x: f64,
    y: f64,
    solid: f64,
    outer: f64,
}

/// `headCircle`: `None` for a short landmark list or a face span under 0.02. Every fourth landmark spans the box.
fn head_circle(face: &[[f64; 2]]) -> Option<Head> {
    if face.len() < EYE_R + 1 {
        return None;
    }
    let (mut min_x, mut max_x, mut min_y, mut max_y) = (1.0_f64, 0.0_f64, 1.0_f64, 0.0_f64);
    for point in face.iter().step_by(4) {
        min_x = js_min(min_x, point[0]);
        max_x = js_max(max_x, point[0]);
        min_y = js_min(min_y, point[1]);
        max_y = js_max(max_y, point[1]);
    }
    let size_box = js_max(max_x - min_x, max_y - min_y);
    let eyes = js_hypot(face[EYE_L][0] - face[EYE_R][0], face[EYE_L][1] - face[EYE_R][1]);
    let size = js_max(size_box, eyes * 2.5);
    if size < 0.02 {
        return None;
    }
    Some(Head { x: (min_x + max_x) / 2.0, y: (min_y + max_y) / 2.0, solid: size * 0.36, outer: size * 0.55 })
}

/// `poseHead`: the head of the person poses[0] describes. One face is taken as is; with several, the one the seen nose sits in.
fn pose_head(faces: &[Vec<[f64; 2]>], nose: Option<&Point>) -> Option<Head> {
    let heads: Vec<Head> = faces.iter().filter_map(|face| head_circle(face)).collect();
    if heads.len() <= 1 {
        return heads.first().copied();
    }
    let nose = seen(nose)?;
    let mut best = None;
    let mut best_distance = f64::INFINITY;
    for head in heads {
        let distance = js_hypot(nose.x - head.x, nose.y - head.y);
        if distance <= head.outer && distance < best_distance {
            (best, best_distance) = (Some(head), distance);
        }
    }
    best
}

/// JS `Math.sign`: NaN and the zeros return themselves.
fn sign(value: f64) -> f64 {
    if value > 0.0 { 1.0 } else if value < 0.0 { -1.0 } else { value }
}

/// The one horizontal remap shared by every row (`applyBodyShape`): body axis, row range and the peak shift.
struct Shape {
    axis: f64,
    span: f64,
    peak: f64,
    shoulder_y: f64,
    hip_y: f64,
}

impl Shape {
    /// Backward x shift at a sample: sine profile inside the reach, cosine falloff to the image edge, damped towards the torso centre.
    fn shift(&self, x: f64, y: f64) -> f64 {
        let d = x - self.axis;
        let edge = if d < 0.0 { self.axis } else { 1.0 - self.axis };
        let reach = js_min(SHAPE_REACH * self.span, edge * 0.8);
        let t = d.abs();
        let profile = if t <= reach {
            js_sin((PI / 2.0) * t / reach)
        } else {
            js_cos((PI / 2.0) * js_min(1.0, (t - reach) / (edge - reach)))
        };
        let centre_weight = 1.0 - (1.0 - smooth(0.0, reach, t)) * (1.0 - smooth(self.shoulder_y, self.hip_y, y));
        sign(d) * self.peak * profile * centre_weight
    }
}

/// `applyBodyShape` setup: `None` when the slider is 0, a shoulder or hip is not seen, or the axis cannot work.
fn shape(amount: f64, pose: &[Point]) -> Option<Shape> {
    let amount = js_max(-1.0, js_min(1.0, amount));
    let joint = |index: usize| seen(pose.get(index));
    let (left_shoulder, right_shoulder, left_hip, right_hip) = (joint(11), joint(12), joint(23), joint(24));
    if amount == 0.0 {
        return None;
    }
    let (left_shoulder, right_shoulder, left_hip, right_hip) = (left_shoulder?, right_shoulder?, left_hip?, right_hip?);
    let span = (left_shoulder.x - right_shoulder.x).abs();
    let torso_axis = (0.0 + left_shoulder.x + right_shoulder.x + left_hip.x + right_hip.x) / 4.0;
    let axis = match joint(0) {
        Some(nose) => torso_axis + js_max(-(SHAPE_AXIS_SHIFT * span), js_min(SHAPE_AXIS_SHIFT * span, nose.x - torso_axis)),
        None => torso_axis,
    };
    if !(span > 0.01) || axis <= 0.0 || axis >= 1.0 {
        return None;
    }
    let peak = amount * (if amount > 0.0 { SHAPE_NARROW } else { SHAPE_WIDE }) * span;
    Some(Shape { axis, span, peak, shoulder_y: (left_shoulder.y + right_shoulder.y) / 2.0, hip_y: (left_hip.y + right_hip.y) / 2.0 })
}

/// `bodyWidthActive` for the keys the recipe reader lets through: `waistLeft` and `waistRight` are refused unless 0, so
/// `bodyWidth`, `thigh`, `shank` and the waist contour sliders (W5, waist.rs) are what is left to test. With only the waist
/// contour set, `applyBodyWidth` itself draws nothing: the active test is what keeps the map from being skipped.
pub fn body_width_active(body: &Body) -> bool {
    body.body_width != 0.0 || body.thigh != 0.0 || body.shank != 0.0 || waist_contour_active(body)
}

/// `applyBodyWidth`: `data` is the width * height * 2 map after the earlier lanes. Nothing moves without a pose.
pub fn apply_body_width(data: &mut [f32], body: &Body, detection: Option<&Detection>) {
    let Some(detection) = detection else { return };
    let Some(pose) = detection.poses.first() else { return };
    let head = pose_head(&detection.faces, pose.first());
    let Some(shape) = shape(body.body_width, pose) else { return };
    for cell in data.chunks_exact_mut(2) {
        let (sample_x, sample_y) = (cell[0] as f64, cell[1] as f64);
        let mut delta = shape.shift(sample_x, sample_y);
        if let Some(head) = head {
            delta *= smooth(head.solid, head.outer, js_hypot(sample_x - head.x, sample_y - head.y));
        }
        if delta != 0.0 {
            cell[0] = js_max(0.0, js_min(1.0, sample_x + delta)) as f32;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn face(cx: f64, cy: f64, radius: f64) -> Vec<[f64; 2]> {
        (0..478).map(|i| if i % 4 == 0 { [cx + radius * (i % 8) as f64 / 8.0, cy + radius * (i % 12) as f64 / 12.0] } else { [cx, cy] }).collect()
    }

    fn pose(nose: Option<f64>) -> Vec<Point> {
        let mut points = vec![Point { x: 0.5, y: 0.5, visibility: Some(0.0) }; 33];
        for (index, x, y) in [(11, 0.6, 0.25), (12, 0.4, 0.25), (23, 0.57, 0.5), (24, 0.43, 0.5)] {
            points[index] = Point { x, y, visibility: Some(0.9) };
        }
        if let Some(x) = nose {
            points[0] = Point { x, y: 0.1, visibility: None };
        }
        points
    }

    #[test]
    fn a_tiny_face_has_no_head() {
        assert!(head_circle(&face(0.5, 0.1, 0.005)).is_none());
        assert!(head_circle(&face(0.5, 0.1, 0.1)[..200]).is_none());
        assert!(head_circle(&face(0.5, 0.1, 0.1)).is_some());
    }

    #[test]
    fn with_several_faces_the_nose_picks_the_head() {
        let faces = vec![face(0.2, 0.1, 0.1), face(0.7, 0.1, 0.1)];
        let near_second = Point { x: 0.74, y: 0.12, visibility: None };
        assert!(pose_head(&faces, Some(&near_second)).is_some_and(|head| head.x > 0.5));
        assert!(pose_head(&faces, None).is_none());
        assert!(pose_head(&faces[..1], None).is_some());
    }

    #[test]
    fn narrowing_pulls_the_body_edge_inwards_and_needs_a_pose() {
        let body = |width| Body { neck: 0.2, waist: 0.5, feet: 0.9, body_width: width, ..Body::default() };
        let identity = |x: f32| vec![x, 0.4];
        let detection = Detection { faces: vec![face(0.5, 0.1, 0.1)], poses: vec![pose(Some(0.5))], ..Detection::default() };
        let mut narrow = identity(0.6);
        apply_body_width(&mut narrow, &body(1.0), Some(&detection));
        assert!(narrow[0] > 0.6 && narrow[1] == 0.4, "{narrow:?}");
        let mut wide = identity(0.6);
        apply_body_width(&mut wide, &body(-1.0), Some(&detection));
        assert!(wide[0] < 0.6);
        for (width, detection) in [(1.0, None), (1.0, Some(Detection::default())), (0.0, Some(detection))] {
            let mut cell = identity(0.6);
            apply_body_width(&mut cell, &body(width), detection.as_ref());
            assert_eq!(cell, identity(0.6));
        }
    }
}
