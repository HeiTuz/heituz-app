//! Regions that keep other faces and visible hands still during portrait edits.

use crate::detection::Detection;
use crate::face::handle::FeatureRegion;
use crate::face::topology::Topology;
use crate::js::{js_hypot, js_max, js_min};
use crate::tables::generated::MEDIAPIPE_478;

fn bounds(points: &[[f64; 2]], margin: f64) -> FeatureRegion {
    let limits = |axis| points.iter().fold([f64::INFINITY, f64::NEG_INFINITY], |[lo, hi], point| {
        [js_min(lo, point[axis]), js_max(hi, point[axis])]
    });
    let [left, right] = limits(0);
    let [top, bottom] = limits(1);
    FeatureRegion {
        centre: [(left + right) / 2.0, (top + bottom) / 2.0],
        axes: [[1.0, 0.0], [0.0, 1.0]],
        half_size: [(right - left) / 2.0 + margin, (bottom - top) / 2.0 + margin],
        feather: js_max(margin, 0.003),
    }
}

pub fn regions(detection: &Detection<'_>, selected: u32, topo: &Topology) -> Vec<FeatureRegion> {
    let min_points = MEDIAPIPE_478.get("minPoints").unwrap().num() as usize;
    let [a, b] = topo.width_ends;
    let mut regions = Vec::new();
    for (index, points) in detection.faces.iter().enumerate() {
        if index != selected as usize && points.len() >= min_points {
            let width = (points[b][0] - points[a][0]).abs();
            regions.push(bounds(&points[..min_points], width * 0.12));
        }
    }
    for pose in &detection.poses {
        for indices in [[15, 17, 19, 21], [16, 18, 20, 22]] {
            let points: Vec<_> = indices.iter().filter_map(|&index| pose.get(index))
                .filter(|p| p.visibility.unwrap_or(0.0) > 0.5).map(|p| [p.x, p.y]).collect();
            if let [a, b, ..] = points.as_slice() {
                let palm = js_hypot(a[0] - b[0], a[1] - b[1]);
                regions.push(bounds(&points, js_max(0.005, palm * 0.4)));
            }
        }
    }
    regions
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::face::topology::Topology;

    /// A second face's protection margin is 12% of its width. No golden case has a second face, so the margin is pinned directly on a
    /// hand-built one: the region around a face spanning 0.25..0.75 must come out at half size 0.25 + 0.5 * 0.12 (recorded bits).
    #[test]
    fn a_second_face_is_protected_by_twelve_percent_of_its_width() {
        let topo = Topology::mediapipe_478();
        let min_points = MEDIAPIPE_478.get("minPoints").unwrap().num() as usize;
        let mut points = vec![[0.5, 0.5]; min_points];
        let [a, b] = topo.width_ends;
        points[a] = [0.25, 0.25];
        points[b] = [0.75, 0.75];
        let detection = Detection {
            original_w: 1000, original_h: 1000, faces: vec![Vec::new(), points], ..Detection::default()
        };
        let regions = regions(&detection, 0, topo);
        assert_eq!(regions.len(), 1);
        let region = regions[0];
        // Recorded from the unmutated build (f64 bits): half size 0.25 + 0.5 * 0.12, feather = max(0.06, 0.003).
        assert_eq!(region.half_size.map(|v| v.to_bits()), [4599256083455845335; 2]);
        assert_eq!(region.feather.to_bits(), 4588807732320345784);
        assert_eq!((region.centre[0], region.centre[1]), (0.5, 0.5));
        assert_eq!((region.axes[0], region.axes[1]), ([1.0, 0.0], [0.0, 1.0]));
    }
}
