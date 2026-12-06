//! Segmentation mask samples (face/mask.ts). The planes are f32 (`Float32Array`), read as f64; every sum is f64 in the TypeScript order.

use crate::detection::{Point, Segmentation};
use crate::js::{js_hypot, js_max, js_min};

/// `smooth`: smoothstep of the value clamped to 0..1.
pub fn smooth(t: f64) -> f64 {
    let x = js_max(0.0, js_min(1.0, t));
    x * x * (3.0 - 2.0 * x)
}

pub(crate) struct BilinearSample {
    i00: usize,
    i01: usize,
    i10: usize,
    i11: usize,
    fx: f64,
    fy: f64,
}

impl BilinearSample {
    #[inline]
    pub(crate) fn new(mask: &Segmentation, x: f64, y: f64) -> Self {
        let (w, h) = (mask.width, mask.height);
        let px = js_max(0.0, js_min((w - 1) as f64, x * w as f64 - 0.5));
        let py = js_max(0.0, js_min((h - 1) as f64, y * h as f64 - 0.5));
        // `as usize` is exact here: both values are in 0..=side-1 (a NaN would read cell 0, where JavaScript reads `undefined`)
        let (x0, y0) = (px.floor() as usize, py.floor() as usize);
        let (x1, y1) = ((w - 1).min(x0 + 1), (h - 1).min(y0 + 1));
        Self { i00: y0 * w + x0, i01: y0 * w + x1, i10: y1 * w + x0, i11: y1 * w + x1, fx: px - x0 as f64, fy: py - y0 as f64 }
    }

    #[inline]
    pub(crate) fn read(&self, plane: &[f32]) -> f64 {
        let a = plane[self.i00] as f64 * (1.0 - self.fx) + plane[self.i01] as f64 * self.fx;
        let b = plane[self.i10] as f64 * (1.0 - self.fx) + plane[self.i11] as f64 * self.fx;
        a * (1.0 - self.fy) + b * self.fy
    }
}

/// `probability`: bilinear sample of class plane `kind` at the normalized point (x, y).
pub fn probability(mask: &Segmentation, kind: usize, x: f64, y: f64) -> f64 {
    BilinearSample::new(mask, x, y).read(mask.plane(kind))
}

/// `faceMaskWeight`: how sure the mask is that (x, y) is hair or face skin and not background, body skin, clothes or others.
pub fn face_mask_weight(mask: &Segmentation, x: f64, y: f64) -> f64 {
    let sample = BilinearSample::new(mask, x, y);
    let foreground = js_max(sample.read(mask.plane(1)), sample.read(mask.plane(3)));
    let outside = js_max(
        js_max(js_max(sample.read(mask.plane(0)), sample.read(mask.plane(2))), sample.read(mask.plane(4))),
        sample.read(mask.plane(5)),
    );
    smooth((foreground - outside - 0.05) / 0.5)
}

/// `occlusion`: 0.15 where a hand (body skin above face skin) or a seen wrist covers the landmark, else 1.
pub fn occlusion(mask: &Segmentation, point: [f64; 2], wrists: &[Point]) -> f64 {
    let face = probability(mask, 3, point[0], point[1]);
    let hand = probability(mask, 2, point[0], point[1]);
    let near_wrist = wrists.iter().any(|wrist| wrist.visibility.unwrap_or(0.0) > 0.5 && js_hypot(wrist.x - point[0], wrist.y - point[1]) < 0.12);
    if hand > face || near_wrist { 0.15 } else { 1.0 }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A 2 x 2 mask whose class `kind` is `value` everywhere and 0 elsewhere.
    fn flat(kind: usize, value: f32) -> Vec<f32> {
        let mut planes = vec![0.0f32; 6 * 4];
        planes[kind * 4..kind * 4 + 4].fill(value);
        planes
    }

    #[test]
    fn smooth_clamps_and_is_the_smoothstep() {
        assert_eq!((smooth(-1.0), smooth(0.0), smooth(0.5), smooth(1.0), smooth(7.0)), (0.0, 0.0, 0.5, 1.0, 1.0));
        assert_eq!(smooth(0.25), 0.25 * 0.25 * (3.0 - 2.0 * 0.25));
    }

    /// The sample is bilinear between cell centres and holds the edge value outside them.
    #[test]
    fn probability_interpolates_and_clamps_to_the_edge_cells() {
        let mut planes = flat(1, 0.0);
        planes[4..8].copy_from_slice(&[0.0, 1.0, 0.0, 1.0]); // class 1: left column 0, right column 1
        let mask = Segmentation::new(2, 2, &planes).unwrap();
        assert_eq!(probability(&mask, 1, 0.5, 0.5), 0.5);
        assert_eq!(probability(&mask, 1, 0.0, 0.0), 0.0);
        assert_eq!(probability(&mask, 1, 1.0, 1.0), 1.0);
        assert_eq!(probability(&mask, 1, 0.375, 0.5), 0.25);
    }

    #[test]
    fn face_mask_weight_and_occlusion_read_their_classes() {
        let skin = flat(3, 1.0);
        let mask = Segmentation::new(2, 2, &skin).unwrap();
        assert_eq!(face_mask_weight(&mask, 0.5, 0.5), 1.0);
        assert_eq!(occlusion(&mask, [0.5, 0.5], &[]), 1.0);
        let wrist = Point { x: 0.55, y: 0.5, visibility: Some(0.6) };
        assert_eq!(occlusion(&mask, [0.5, 0.5], &[wrist]), 0.15);
        assert_eq!(occlusion(&mask, [0.5, 0.5], &[Point { visibility: None, ..wrist }]), 1.0);
        let hand = flat(2, 1.0);
        assert_eq!(occlusion(&Segmentation::new(2, 2, &hand).unwrap(), [0.5, 0.5], &[]), 0.15);
    }
}
