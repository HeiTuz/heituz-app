//! F5 head zoom v2. The feature, contour and displaced rings stay in f64.

use crate::face::context::FaceContext;
use crate::face::recipe::{key_index, Side};
use crate::face::weights::{build_person_weights, sample_weight};
use crate::face::FaceFrame;
use crate::fdlibm::{atan2, cos, sin};
use crate::js::{js_hypot, js_max, js_min};

pub const PORTED: bool = true;
const POINTS: usize = 120;
const STRENGTH: f64 = 0.12;
const OUTER_RATIO: f64 = 1.7;
const PERSON_FEATHER: f64 = 0.015;

type Point = [f64; 2];
type Ring = [f64; POINTS];

struct Keepout {
    centre: Point,
    radius: f64,
}

struct Mesh {
    centre: Point,
    aspect: f64,
    core: Ring,
    contour: Ring,
    moved: Ring,
    keepouts: Vec<Keepout>,
}

fn convex_hull(mut points: Vec<Point>) -> Vec<Point> {
    fn half(points: impl Iterator<Item = Point>) -> Vec<Point> {
        let mut chain: Vec<Point> = Vec::new();
        for p in points {
            while chain.len() >= 2 {
                let [ox, oy] = chain[chain.len() - 2];
                let [ax, ay] = chain[chain.len() - 1];
                if !((ax - ox) * (p[1] - oy) - (ay - oy) * (p[0] - ox) <= 0.0) {
                    break;
                }
                chain.pop();
            }
            chain.push(p);
        }
        chain.pop();
        chain
    }
    points.sort_by(|a, b| {
        let dx = a[0] - b[0];
        let delta = if dx == 0.0 || dx.is_nan() { a[1] - b[1] } else { dx };
        delta.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal)
    });
    let mut hull = half(points.iter().copied());
    hull.extend(half(points.into_iter().rev()));
    hull
}

fn radii(polygon: &[Point], centre: Point) -> Ring {
    std::array::from_fn(|k| {
        let angle = k as f64 / POINTS as f64 * std::f64::consts::PI * 2.0;
        let (dx, dy) = (cos(angle), sin(angle));
        let mut radius = 0.0;
        for (&p, &q) in polygon.iter().cycle().skip(polygon.len().saturating_sub(1)).zip(polygon) {
            let (ax, ay) = (p[0] - centre[0], p[1] - centre[1]);
            let (ex, ey) = (q[0] - p[0], q[1] - p[1]);
            let determinant = dx * ey - dy * ex;
            if determinant.abs() < 1e-12 {
                continue;
            }
            let along = (ax * ey - ay * ex) / determinant;
            let edge = (ax * dy - ay * dx) / determinant;
            if along > 0.0 && (0.0..=1.0).contains(&edge) {
                radius = js_max(radius, along);
            }
        }
        radius
    })
}

fn smooth_ring(mut ring: Ring) -> Ring {
    for _ in 0..3 {
        ring = std::array::from_fn(|k| {
            let at = |offset| ring[(k + POINTS - 2 + offset) % POINTS];
            (at(0usize) + at(1) + at(2) + at(3) + at(4)) / 5.0
        });
    }
    ring
}

fn ring_at(ring: &Ring, angle: f64) -> f64 {
    let position = (angle / std::f64::consts::TAU % 1.0 + 1.0) % 1.0 * POINTS as f64;
    let k = position.floor();
    let t = position - k;
    let k = k as usize;
    ring[k % POINTS] * (1.0 - t) + ring[(k + 1) % POINTS] * t
}

fn keepouts_for(frame: &FaceFrame<'_>) -> Vec<Keepout> {
    let mut keepouts: Vec<_> = FaceContext::new(frame.points, frame.detection, frame.topo).into_iter()
        .flat_map(|ctx| ctx.wrists)
        .filter(|w| w.visibility.unwrap_or(0.0) > 0.5)
        .map(|w| Keepout { centre: [w.x, w.y], radius: 0.05 })
        .collect();
    for (index, face) in frame.detection.faces.iter().enumerate() {
        if index == frame.face.selected as usize {
            continue;
        }
        let oval: Vec<_> = frame.topo.face_oval.iter().filter_map(|&i| face.get(i)).collect();
        if oval.len() != frame.topo.face_oval.len() {
            continue;
        }
        let limits = |axis| oval.iter().fold([f64::INFINITY, f64::NEG_INFINITY], |[lo, hi], p| {
            [js_min(lo, p[axis]), js_max(hi, p[axis])]
        });
        let ([left, right], [top, bottom]) = (limits(0usize), limits(1));
        keepouts.push(Keepout { centre: [(left + right) / 2.0, (top + bottom) / 2.0], radius: js_max(bottom - top, 0.05) * 0.75 });
    }
    keepouts
}

fn build_mesh(frame: &FaceFrame<'_>, value: f64) -> Option<Mesh> {
    if value == 0.0 {
        return None;
    }
    let aspect = frame.detection.original_w as f64 / frame.detection.original_h as f64;
    let pick = |index| frame.points.get(index).map(|&[x, y]: &Point| [x * aspect, y]);
    let features: Vec<_> = frame.topo.eyes_and_brows.iter().chain(&frame.topo.nose_and_mouth)
        .copied().filter_map(pick).collect();
    let oval: Vec<_> = frame.topo.face_oval.iter().copied().filter_map(pick).collect();
    if features.len() < 3 || oval.len() != frame.topo.face_oval.len() {
        return None;
    }

    let centre = [0, 1].map(|axis| features.iter().fold(0.0, |sum, p| sum + p[axis]) / features.len() as f64);
    let contour = smooth_ring(radii(&oval, centre));
    let hull = smooth_ring(radii(&convex_hull(features), centre));
    let amount = js_max(-1.0, js_min(1.0, value / 100.0));
    let least_travel = contour.iter().fold(0.0, |sum, r| sum + r) / POINTS as f64 * STRENGTH * 0.6;
    let travel: Ring = std::array::from_fn(|k| js_max(least_travel, js_min(contour[k] * STRENGTH, (contour[k] - hull[k]) / 2.0)));
    let core = std::array::from_fn(|k| {
        let radius = hull[k];
        js_min(radius + js_min(radius * 0.06, js_max(0.0, contour[k] - radius) * 0.3), contour[k] - travel[k] * 1.6)
    });
    let moved = std::array::from_fn(|k| contour[k] + amount * travel[k]);
    Some(Mesh { centre, aspect, core, contour, moved, keepouts: keepouts_for(frame) })
}

fn keepout_weight(mesh: &Mesh, x: f64, y: f64) -> f64 {
    mesh.keepouts.iter().fold(1.0, |weight, keepout| {
        let distance = js_hypot((x - keepout.centre[0]) * mesh.aspect, y - keepout.centre[1]) / keepout.radius;
        let t = js_max(0.0, js_min(1.0, (distance - 1.0) / (1.6 - 1.0)));
        weight * (t * t * (3.0 - 2.0 * t))
    })
}

fn source(mesh: &Mesh, x: f64, y: f64) -> Point {
    let dx = x * mesh.aspect - mesh.centre[0];
    let dy = y - mesh.centre[1];
    let radius = js_hypot(dx, dy);
    if radius == 0.0 {
        return [x, y];
    }
    let angle = atan2(dy, dx);
    let (core, contour, moved) = (ring_at(&mesh.core, angle), ring_at(&mesh.contour, angle), ring_at(&mesh.moved, angle));
    let outer = contour * OUTER_RATIO;
    if radius <= core || radius >= outer {
        return [x, y];
    }
    let source = if radius < moved {
        core + (radius - core) * (contour - core) / (moved - core)
    } else {
        contour + (radius - moved) * (outer - contour) / (outer - moved)
    };
    let gain = (source / radius - 1.0) * keepout_weight(mesh, x, y);
    [x + dx * gain / mesh.aspect, y + dy * gain]
}

pub fn apply(data: &mut [f32], frame: &FaceFrame<'_>) -> Result<(), crate::Error> {
    let value = frame.face.value(key_index("headZoom"), Side::Left);
    let Some(mesh) = build_mesh(frame, value) else { return Ok(()) };
    let outer = mesh.contour.iter().copied().fold(f64::NEG_INFINITY, js_max) * OUTER_RATIO;
    let [cx, cy] = mesh.centre;
    let bounds = [(cx - outer) / mesh.aspect, (cx + outer) / mesh.aspect, cy - outer, cy + outer];
    let person = build_person_weights(&frame.mask, bounds, PERSON_FEATHER)?;
    for cell in data.chunks_exact_mut(2) {
        let (x, y) = (cell[0] as f64, cell[1] as f64);
        let weight = sample_weight(&person, x, y);
        if weight == 0.0 {
            continue;
        }
        let [sx, sy] = source(&mesh, x, y);
        cell[0] = js_max(0.0, js_min(1.0, x + (sx - x) * weight)) as f32;
        cell[1] = js_max(0.0, js_min(1.0, y + (sy - y) * weight)) as f32;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn radii_include_a_determinant_at_the_limit() {
        let polygon = [[0.125, 0.0], [0.75, 0.0], [0.75, 1e-12], [0.625, 0.25], [0.125, 0.25]];
        assert_eq!(radii(&polygon, [0.25, 5e-13])[0], 0.5);
    }

    #[test]
    fn a_point_on_the_moved_ring_rounds_to_the_reference_f32() {
        // headContourSource의 이 지점은 인접한 두 f32 사이의 정확한 중점이다.
        let contour = 0.029373138211667538;
        let mesh = Mesh {
            centre: [0.0, 0.5], aspect: 1.0,
            core: [0.00224; POINTS], contour: [contour; POINTS], moved: [0.03125; POINTS], keepouts: Vec::new(),
        };
        let point = source(&mesh, 0.03125, 0.5);
        assert_eq!(point, [contour, 0.5]);
        assert_eq!((point[0] as f32).to_bits(), 0x3cf0_9ff0);
    }
}
