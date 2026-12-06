//! Port of ui/src/lib/retouch/skinGeometry.ts (the Plane helpers the analysis builds on).

use super::js::{js_hypot, js_round};

/// skinGeometry.ts Plane: a width x height Float32Array grid.
#[derive(Debug, Clone)]
pub struct Plane {
    pub data: Vec<f32>,
    pub width: usize,
    pub height: usize,
}

impl Plane {
    pub fn new(width: usize, height: usize) -> Self {
        Plane { data: vec![0.0; width * height], width, height }
    }
}

/// skinGeometry.ts Pt.
pub type Pt = [f64; 2];

/// skinGeometry.ts ring: landmarks of one ring in pixel units of a width x height grid.
pub fn ring(face: &[[f64; 2]], indices: &[usize], width: usize, height: usize) -> Vec<Pt> {
    indices
        .iter()
        .map(|&i| [face[i][0] * width as f64, face[i][1] * height as f64])
        .collect()
}

/// skinGeometry.ts grow: scales a polygon around its centre; sx and sy grow it (or shrink it below 1).
pub fn grow(points: &[Pt], sx: f64, sy: f64) -> Vec<Pt> {
    let n = points.len() as f64;
    let cx = points.iter().map(|p| p[0]).sum::<f64>() / n;
    let cy = points.iter().map(|p| p[1]).sum::<f64>() / n;
    points.iter().map(|p| [cx + (p[0] - cx) * sx, cy + (p[1] - cy) * sy]).collect()
}

/// skinGeometry.ts fillPolygon: even-odd scanline fill, writing value into the plane (max with what is there).
pub fn fill_polygon(plane: &mut Plane, points: &[Pt], value: f32) {
    if points.len() < 3 {
        return;
    }
    let (width, height) = (plane.width, plane.height);
    let top = (points.iter().map(|p| p[1]).fold(f64::INFINITY, f64::min)).floor().max(0.0) as usize;
    let bottom = (points.iter().map(|p| p[1]).fold(f64::NEG_INFINITY, f64::max)).ceil().min(height as f64 - 1.0) as usize;
    for y in top..=bottom {
        let sy = y as f64 + 0.5;
        let mut cross: Vec<f64> = Vec::new();
        for i in 0..points.len() {
            let (a, b) = (points[i], points[(i + 1) % points.len()]);
            if (a[1] <= sy && b[1] > sy) || (b[1] <= sy && a[1] > sy) {
                cross.push(a[0] + ((sy - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
            }
        }
        cross.sort_by(|p, q| p.partial_cmp(q).unwrap());
        // TypeScript walks even k while k + 1 < cross.length, i.e. exactly floor(len/2) pairs.
        for pair in 0..cross.len() / 2 {
            let from = (cross[2 * pair] - 0.5).ceil().max(0.0) as usize;
            let to = (cross[2 * pair + 1] - 0.5).floor().min(width as f64 - 1.0) as usize;
            if from <= to {
                for x in from..=to {
                    let cell = &mut plane.data[y * width + x];
                    *cell = cell.max(value);
                }
            }
        }
    }
}

/// skinGeometry.ts fillDisc.
pub fn fill_disc(plane: &mut Plane, center: Pt, radius: f64, value: f32) {
    let (width, height) = (plane.width, plane.height);
    let y0 = (center[1] - radius).floor().max(0.0) as usize;
    let y1 = (center[1] + radius).ceil().min(height as f64 - 1.0) as usize;
    let x0 = (center[0] - radius).floor().max(0.0) as usize;
    let x1 = (center[0] + radius).ceil().min(width as f64 - 1.0) as usize;
    for y in y0..=y1 {
        for x in x0..=x1 {
            let dx = x as f64 + 0.5 - center[0];
            let dy = y as f64 + 0.5 - center[1];
            if dx * dx + dy * dy <= radius * radius {
                let cell = &mut plane.data[y * width + x];
                *cell = cell.max(value);
            }
        }
    }
}

/// skinGeometry.ts blurPlane: separable box blur repeated three times (close to a Gaussian); radius in pixels.
pub fn blur_plane(plane: &mut Plane, radius: f64) {
    let r = js_round(radius) as i64;
    if r < 1 {
        return;
    }
    let (width, height) = (plane.width, plane.height);
    let mut tmp = vec![0.0f32; plane.data.len()];
    let pass = |src: &[f32], dst: &mut [f32], length: usize, lines: usize, stride: usize, step: usize| {
        let norm = 1.0f64 / (2 * r + 1) as f64;
        for line in 0..lines {
            let offset = line * stride;
            let mut sum = 0.0f64;
            for i in -r..=r {
                sum += src[offset + (i.clamp(0, length as i64 - 1) as usize) * step] as f64;
            }
            for i in 0..length {
                dst[offset + i * step] = (sum * norm) as f32;
                let add = src[offset + ((i as i64 + r + 1).min(length as i64 - 1) as usize) * step] as f64;
                let sub = src[offset + ((i as i64 - r).max(0) as usize) * step] as f64;
                sum += add - sub;
            }
        }
    };
    for _ in 0..3 {
        pass(&plane.data, &mut tmp, width, height, width, 1);
        pass(&tmp, &mut plane.data, height, width, 1, width);
    }
}

/// skinGeometry.ts faceWidth: horizontal distance between the cheek landmarks, as a fraction of the image width.
pub fn face_width(face: &[[f64; 2]]) -> f64 {
    let ends = crate::skin::mask::topology_width_ends();
    let right = face[ends[0]];
    let left = face[ends[1]];
    js_hypot(left[0] - right[0], left[1] - right[1])
}

/// skinGeometry.ts mouthOpen: inner-lip gap against the face width, in the detection's aspect-corrected space.
pub fn mouth_open(face: &[[f64; 2]], original_ratio: f64) -> bool {
    let topo = crate::skin::mask::topology();
    let (upper, lower) = (face[topo.upper_lip_inner], face[topo.lower_lip_inner]);
    let gap = js_hypot(upper[0] - lower[0], (upper[1] - lower[1]) / original_ratio);
    gap >= face_width(face) * 0.018 // MOUTH_OPEN_RATIO
}
