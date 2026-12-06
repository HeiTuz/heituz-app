//! Face geometry in pixel units and the pose associated with this face.

use crate::detection::{Detection, Point, Segmentation};
use crate::face::mask::occlusion;
use crate::fdlibm::{cos, sin};
use crate::js::{js_hypot, js_max, js_min};

use super::topology::Topology;

pub enum At {
    Landmark(usize),
    Point([f64; 2]),
}

#[derive(Clone)]
pub struct HandleGeometry {
    pub centre: [f64; 2],
    pub radius: [f64; 2],
    pub translation: [f64; 2],
    pub scale: f64,
    pub confidence: f64,
    pub matrix: Option<[f64; 4]>,
}

#[derive(Clone, Copy)]
pub struct Side {
    pub sx: i8,
    pub value: f64,
}

impl Side {
    pub fn index(self, right: usize, left: usize) -> usize {
        if self.sx < 0 { right } else { left }
    }
}

pub fn sides(left: f64, right: f64) -> impl Iterator<Item = Side> {
    [Side { sx: -1, value: right }, Side { sx: 1, value: left }].into_iter().filter(|side| side.value != 0.0)
}

pub struct FaceContext<'a> {
    pub points: &'a [[f64; 2]],
    pub topo: &'a Topology,
    pub pose: Option<&'a [Point]>,
    pub segmentation: Option<Segmentation<'a>>,
    pub wrists: Vec<Point>,
    pub width: f64,
    pub height: f64,
    pub face_width: f64,
    pub centre_x: f64,
}

fn distance(a: [f64; 2], b: [f64; 2], detection: &Detection<'_>) -> f64 {
    js_hypot((a[0] - b[0]) * detection.original_w as f64, (a[1] - b[1]) * detection.original_h as f64)
}

pub fn matching_pose<'a>(points: &[[f64; 2]], detection: &'a Detection<'_>, topo: &Topology) -> Option<&'a [Point]> {
    let nose_index = topo.nose_tip;
    let nose = *points.get(nose_index)?;
    let [a, b] = topo.width_ends;
    let width = distance(*points.get(a)?, *points.get(b)?, detection);
    let mut candidates: Vec<_> = detection.poses.iter()
        .filter(|pose| [0, 11, 12].iter().all(|&i| pose.get(i).and_then(|p| p.visibility).unwrap_or(0.0) > 0.5))
        .map(|pose| (pose.as_slice(), [pose[0].x, pose[0].y]))
        .collect();
    candidates.sort_by(|(_, a), (_, b)| {
        (distance(*a, nose, detection) - distance(*b, nose, detection)).partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal)
    });
    let &(pose, pose_nose) = candidates.first()?;
    if distance(pose_nose, nose, detection) > width * 0.6 {
        return None;
    }
    detection.faces.iter().filter_map(|face| face.get(nose_index))
        .all(|&other| distance(other, pose_nose, detection) >= distance(nose, pose_nose, detection) - 1e-6)
        .then_some(pose)
}

fn clamp_scale(value: f64) -> f64 {
    js_max(-0.35, js_min(0.35, value))
}

impl<'a> FaceContext<'a> {
    pub fn new(points: &'a [[f64; 2]], detection: &'a Detection<'a>, topo: &'a Topology) -> Option<Self> {
        let [a, b] = topo.width_ends;
        let (left, right) = (*points.get(a)?, *points.get(b)?);
        if points.len() < topo.min_points || (right[0] - left[0]).abs() < 0.025 {
            return None;
        }
        Some(Self {
            points, topo, pose: matching_pose(points, detection, topo), segmentation: detection.segmentation,
            wrists: detection.poses.iter().flat_map(|pose| [15, 16].iter().filter_map(|&i| pose.get(i).copied())).collect(),
            width: detection.original_w as f64, height: detection.original_h as f64,
            face_width: distance(right, left, detection), centre_x: (left[0] + right[0]) / 2.0,
        })
    }

    pub fn at(&self, at: &At) -> [f64; 2] {
        match *at { At::Landmark(index) => self.points[index], At::Point(point) => point }
    }

    pub fn mid(&self, points: &[At]) -> [f64; 2] {
        [0, 1].map(|axis| points.iter().fold(0.0, |sum, p| sum + self.at(p)[axis]) / points.len() as f64)
    }

    pub fn delta(&self, a: &At, b: &At) -> [f64; 2] {
        let (a, b) = (self.at(a), self.at(b));
        [(b[0] - a[0]) * self.width / self.face_width, (b[1] - a[1]) * self.height / self.face_width]
    }

    fn base(&self, at: &At, radius: f64) -> HandleGeometry {
        let centre = self.at(at);
        HandleGeometry {
            centre, radius: [radius * self.face_width / self.width, radius * self.face_width / self.height],
            translation: [0.0; 2], scale: 0.0, matrix: None,
            confidence: self.segmentation.map_or(1.0, |mask| occlusion(&mask, centre, &self.wrists)),
        }
    }

    pub fn translate(&self, at: &At, u: f64, v: f64, radius: f64) -> HandleGeometry {
        let limit = 0.45 * radius / js_max(0.45 * radius, js_hypot(u, v));
        HandleGeometry {
            translation: [u * limit * self.face_width / self.width, v * limit * self.face_width / self.height],
            ..self.base(at, radius)
        }
    }

    pub fn grow(&self, at: &At, scale: f64, radius: f64) -> HandleGeometry {
        HandleGeometry { scale: clamp_scale(scale), ..self.base(at, radius) }
    }

    pub fn stretch(&self, at: &At, angle: f64, along: f64, across: f64, radius: f64) -> HandleGeometry {
        let (p, q) = (clamp_scale(along), clamp_scale(across));
        let (c, s) = (cos(angle), sin(angle));
        let xy = (p - q) * c * s;
        let matrix = [p * c * c + q * s * s, xy * self.height / self.width, xy * self.width / self.height, p * s * s + q * c * c];
        HandleGeometry { matrix: Some(matrix), ..self.base(at, radius) }
    }

    pub fn spin(&self, at: &At, phi: f64, radius: f64) -> HandleGeometry {
        let matrix = [0.0, -phi * self.height / self.width, phi * self.width / self.height, 0.0];
        HandleGeometry { matrix: Some(matrix), ..self.base(at, radius) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sides_visit_the_persons_right_first_and_pick_its_landmark() {
        let both: Vec<_> = sides(0.25, -0.5)
            .map(|side| (side.sx, side.value, side.index(234, 454)))
            .collect();
        assert_eq!(both, [(-1, -0.5, 234), (1, 0.25, 454)]);
        assert_eq!(sides(0.25, 0.0).next().map(|side| side.sx), Some(1));
        assert_eq!(sides(0.25, 0.0).count(), 1);
    }

    #[test]
    fn context_uses_the_supplied_minimum_and_nose_index() {
        let mut topo = Topology::mediapipe_478().clone();
        topo.min_points = 3;
        topo.width_ends = [0, 1];
        topo.nose_tip = 2;
        let points = [[0.125, 0.25], [0.375, 0.25], [0.26, 0.25]];
        let pose = |x, shoulder_visibility| {
            let mut joints = vec![Point { x, y: 0.25, visibility: Some(1.0) }; 33];
            joints[11].visibility = Some(shoulder_visibility);
            joints
        };
        let detection = Detection {
            original_w: 128, original_h: 256, faces: vec![points.to_vec()],
            poses: vec![pose(0.26, 0.5), pose(0.38, 1.0), pose(0.29, 1.0)],
            ..Detection::default()
        };
        let context = FaceContext::new(&points, &detection, &topo).unwrap();
        assert_eq!((context.face_width, context.centre_x), (32.0, 0.25));
        assert_eq!(context.pose, Some(detection.poses[2].as_slice()));
        assert!(FaceContext::new(&points[..2], &detection, &topo).is_none());
    }
}
