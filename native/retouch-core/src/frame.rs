//! Measurements on a validated full-range luma plane.
use crate::ffi::HtrFrameQuality;
use std::ops::Range;

pub(crate) fn measure(y: &[u8], stride: usize, xs: Range<usize>, ys: Range<usize>) -> HtrFrameQuality {
    let mut sum = 0u128;
    for row in ys.clone() {
        let start = row * stride;
        for &pixel in &y[start + xs.start..start + xs.end] {
            sum += u128::from(pixel);
        }
    }

    let mut lap_sum = 0i128;
    let mut lap_squares = 0u128;
    for row in ys.start + 1..ys.end - 1 {
        for col in xs.start + 1..xs.end - 1 {
            let i = row * stride + col;
            let lap = i32::from(y[i - 1]) + i32::from(y[i + 1])
                + i32::from(y[i - stride]) + i32::from(y[i + stride]) - 4 * i32::from(y[i]);
            lap_sum += i128::from(lap);
            lap_squares += (lap * lap) as u128;
        }
    }
    let centers = ((xs.len() - 2) * (ys.len() - 2)) as f64;
    let mean_lap = lap_sum as f64 / centers;
    HtrFrameQuality {
        mean_y: sum as f64 / (xs.len() * ys.len()) as f64 / 255.0,
        laplacian_variance: (lap_squares as f64 / centers - mean_lap * mean_lap).max(0.0),
    }
}
