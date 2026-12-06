//! Deterministic synthetic inputs shared by the S1 regression tests.

use crate::skin;

/// A deterministic 478-point synthetic face: an ellipse in normalized coordinates. The TS bench
/// builds the same face with the same LCG.
pub fn synthetic_face() -> Vec<[f64; 2]> {
    let mut state = 42u32;
    let mut next = move || {
        state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        state as f64 / 4294967296.0
    };
    let mut face = Vec::new();
    for i in 0..478 {
        let angle = (i as f64) / 478.0 * std::f64::consts::TAU;
        let wobble = 0.9 + 0.05 * next();
        face.push([0.5 + 0.175 * wobble * angle.cos(), 0.5 + 0.24 * wobble * angle.sin()]);
    }
    face
}

/// The owned class buffers of the synthetic segmentation. The skin analysis reads borrowed class
/// planes, so tests keep this value alive while its view is in use.
pub struct SyntheticSegmentation {
    pub width: usize,
    pub height: usize,
    pub classes: Vec<Vec<f32>>,
}

impl SyntheticSegmentation {
    pub fn view(&self) -> skin::sampler::Segmentation<'_> {
        skin::sampler::Segmentation {
            width: self.width,
            height: self.height,
            classes: self.classes.iter().map(|plane| plane.as_slice()).collect(),
        }
    }
}

/// A deterministic synthetic 256x256 segmentation: skin-ish centre blob, hair band on top.
pub fn synthetic_segmentation() -> SyntheticSegmentation {
    let mut state = 7u32;
    let mut next = move || {
        state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        state as f64 / 4294967296.0
    };
    let (width, height) = (256usize, 256usize);
    let mut classes = vec![vec![0.0f32; width * height]; 6];
    for y in 0..height {
        for x in 0..width {
            let u = (x as f64 + 0.5) / width as f64;
            let v = (y as f64 + 0.5) / height as f64;
            let dx = u - 0.5;
            let dy = v - 0.55;
            let inside = dx * dx / 0.09 + dy * dy / 0.16 < 1.0;
            let noise = next();
            classes[3][y * width + x] = if inside { (0.8 + 0.2 * noise) as f32 } else { 0.02f32 };
            classes[2][y * width + x] = if !inside && v > 0.7 { 0.7 as f32 } else { 0.02 };
            classes[1][y * width + x] = if v < 0.25 { (0.7 + 0.2 * noise) as f32 } else { 0.02 };
            classes[4][y * width + x] = if v > 0.85 { 0.6 } else { 0.01 };
            classes[5][y * width + x] = 0.01;
            classes[0][y * width + x] = 0.02;
        }
    }
    SyntheticSegmentation { width, height, classes }
}

/// A deterministic synthetic RGBA image: warm gradient plus a few dark dots.
pub fn synthetic_image(width: usize, height: usize) -> Vec<u8> {
    let mut state = 99u32;
    let mut next = move || {
        state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        state as f64 / 4294967296.0
    };
    let mut data = vec![0u8; width * height * 4];
    for y in 0..height {
        for x in 0..width {
            let u = x as f64 / width as f64;
            let v = y as f64 / height as f64;
            let i = (y * width + x) * 4;
            data[i] = ((0.75 + 0.1 * u + 0.05 * next()) * 255.0) as u8;
            data[i + 1] = ((0.6 + 0.1 * v + 0.05 * next()) * 255.0) as u8;
            data[i + 2] = ((0.55 + 0.05 * next()) * 255.0) as u8;
            data[i + 3] = 255;
        }
    }
    for spot in [(0.4, 0.5), (0.6, 0.45), (0.55, 0.6), (0.45, 0.65), (0.5, 0.55)] {
        let cx = (spot.0 * width as f64) as usize;
        let cy = (spot.1 * height as f64) as usize;
        for dy in -2i64..=2 {
            for dx in -2i64..=2 {
                if dx * dx + dy * dy <= 4 {
                    let px = (cx as i64 + dx) as usize;
                    let py = (cy as i64 + dy) as usize;
                    let i = (py * width + px) * 4;
                    data[i] = (data[i] as f64 * 0.6) as u8;
                    data[i + 1] = (data[i + 1] as f64 * 0.7) as u8;
                }
            }
        }
    }
    data
}
