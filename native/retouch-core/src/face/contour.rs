//! Pixel-space contour geometry from referenceContour.ts.

use crate::js::{js_hypot, js_max, js_min};
use crate::tables::generated::{Value, MEDIAPIPE_478};

use super::FaceFrame;

pub(super) const COUNT: usize = 56;
pub type Point = [f64; 2];

pub(super) fn landmark_table(name: &str) -> &'static Value {
    MEDIAPIPE_478.get(name).expect("MediaPipe topology field")
}

pub(super) fn pixel(frame: &FaceFrame<'_>, index: usize) -> Point {
    let [x, y] = frame.points[index];
    [x * frame.detection.original_w as f64, y * frame.detection.original_h as f64]
}

fn sub(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1]]
}

fn dot(a: Point, b: Point) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}

fn or_one(value: f64) -> f64 {
    if value == 0.0 || value.is_nan() {
        1.0
    } else {
        value
    }
}

fn unit(delta: Point) -> Point {
    let length = or_one(js_hypot(delta[0], delta[1]));
    delta.map(|v| v / length)
}

pub(super) fn clamp_unit(value: f64) -> f64 {
    js_max(0.0, js_min(1.0, value))
}

fn resample(path: &[Point]) -> [Point; COUNT] {
    let mut lengths = vec![0.0];
    for pair in path.windows(2) {
        let [dx, dy] = sub(pair[1], pair[0]);
        lengths.push(lengths.last().unwrap() + js_hypot(dx, dy));
    }
    let total = *lengths.last().unwrap();
    let mut segment = 1;
    std::array::from_fn(|k| {
        let target = total * k as f64 / (COUNT - 1) as f64;
        while segment < path.len() - 1 && lengths[segment] < target {
            segment += 1;
        }
        let span = or_one(lengths[segment] - lengths[segment - 1]);
        let t = clamp_unit((target - lengths[segment - 1]) / span);
        let a = path[segment - 1];
        let [dx, dy] = sub(path[segment], a);
        [a[0] + dx * t, a[1] + dy * t]
    })
}

pub(super) struct Contour {
    pub points: [Point; COUNT],
    pub normals: [Point; COUNT],
    pub tangents: [Point; COUNT],
    pub width: f64,
}

pub(super) fn face_contour(frame: &FaceFrame<'_>) -> Option<Contour> {
    if frame.points.len() < landmark_table("minPoints").num() as usize {
        return None;
    }
    let path: Vec<_> = landmark_table("contourPath").items().iter().map(|i| pixel(frame, i.num() as usize)).collect();
    let points = resample(&path);
    let anchor = pixel(frame, landmark_table("noseTip").num() as usize);
    let [left, right] = frame.topo.width_ends.map(|i| pixel(frame, i));
    let [dx, dy] = sub(right, left);
    let width = js_hypot(dx, dy);
    if width <= 8.0 || width.is_nan() {
        return None;
    }
    let tangents = std::array::from_fn(|i: usize| unit(sub(points[(i + 1).min(COUNT - 1)], points[i.saturating_sub(1)])));
    let normals = std::array::from_fn(|i| {
        let [tx, ty] = tangents[i];
        let normal = [ty, -tx];
        if dot(sub(points[i], anchor), normal) < 0.0 {
            [-ty, tx]
        } else {
            normal
        }
    });
    Some(Contour {
        points,
        normals,
        tangents,
        width,
    })
}

pub(super) fn kernel(distance: f64, radius: f64) -> f64 {
    let r = distance / radius;
    if r >= 1.0 {
        return 0.0;
    }
    let v = 1.0 - r * r;
    v * v
}

pub struct YawScale {
    pub axis: Point,
    pub(super) share: f64,
    origin: Point,
    direction: f64,
    start: f64,
    run: f64,
}

impl YawScale {
    pub fn at(&self, point: Point) -> f64 {
        if self.share == 0.0 {
            return 1.0;
        }
        let d = self.direction * dot(sub(point, self.origin), self.axis);
        1.0 - 2.0 * self.share.abs() * clamp_unit((d - self.start) / self.run)
    }
}

fn js_sign(value: f64) -> f64 {
    if value == 0.0 || value.is_nan() {
        value
    } else {
        value.signum()
    }
}

pub fn yaw_scale(frame: &FaceFrame<'_>) -> YawScale {
    let eye_mid = |side: usize| {
        let [ax, ay] = pixel(frame, landmark_table("eyeOuter").items()[side].num() as usize);
        let [bx, by] = pixel(frame, landmark_table("eyeInner").items()[side].num() as usize);
        [(ax + bx) / 2.0, (ay + by) / 2.0]
    };
    let axis = unit(sub(eye_mid(1), eye_mid(0)));
    let origin = pixel(frame, landmark_table("noseBridgeTop").num() as usize);
    let [left, right] = frame.topo.width_ends.map(|i| pixel(frame, i));
    let hr = -dot(sub(left, origin), axis);
    let hl = dot(sub(right, origin), axis);
    let e = if hr > 0.0 && hl > 0.0 { (hl - hr) / (hl + hr) } else { js_sign(hl - hr) };
    let share = js_sign(e) * js_min(0.5, js_max(0.0, e.abs() - 0.08));
    let (direction, half, near) = if share > 0.0 { (-1.0, hr, hl) } else { (1.0, hl, hr) };
    let run = js_max(js_max(half, 0.25 * near), 1e-6);
    YawScale {
        axis,
        share,
        origin,
        direction,
        start: half - run,
        run,
    }
}

#[cfg(test)]
mod tests {
    use super::resample;

    #[test]
    fn resample_keeps_the_segment_at_the_tie_and_multiplies_before_dividing() {
        let points = resample(&[[1.0, 0.0], [f64::EPSILON / 4.0, 0.0], [54.0, 0.0]]);
        assert_eq!(points[1], [0.0, 0.0]); // t = 1 on the first segment rounds away the tiny endpoint.
        assert_eq!(points[7], [6.0, 0.0]); // total = 55; evaluating 7 / 55 first gives one ulp less.
    }
}
