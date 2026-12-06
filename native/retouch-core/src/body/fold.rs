//! warpFold.ts: the fold guard of the body blobs. `foldFreeScale` and its private forward-difference Jacobian keep the TypeScript
//! order of operations; the bisection runs the same 12 steps in the same order (it is not written in closed form).

use crate::js::js_min;

/// Smallest Jacobian determinant of the backward map `data` + s * `delta` over the grid, in source pixels per output pixel.
/// `data` holds normalized source positions and `delta` source-pixel moves.
fn min_jacobian(data: &[f32], delta: &[f64], size: [usize; 2], image: [f64; 2], s: f64) -> f64 {
    let [width, height] = size;
    let [w, h] = image;
    let mut lowest = f64::INFINITY;
    let (cell_x, cell_y) = (w / width as f64, h / height as f64);
    for y in 0..height - 1 {
        for x in 0..width - 1 {
            let i = (y * width + x) * 2;
            let (r, d) = (i + 2, i + width * 2);
            let px = |k: usize| data[k] as f64 * w + s * delta[k];
            let py = |k: usize| data[k + 1] as f64 * h + s * delta[k + 1];
            let a = (px(r) - px(i)) / cell_x;
            let b = (px(d) - px(i)) / cell_y;
            let c = (py(r) - py(i)) / cell_x;
            let e = (py(d) - py(i)) / cell_y;
            lowest = js_min(lowest, a * e - b * c);
        }
    }
    lowest
}

/// 1 when adding `delta` keeps `minimum` (or what the map already had, if lower); otherwise the largest scale that does.
pub fn fold_free_scale(data: &[f32], delta: &[f64], size: [usize; 2], image: [f64; 2], minimum: f64) -> f64 {
    // A grid without a cell has no Jacobian: the TypeScript minimum stays Infinity, passes the comparison at scale 1 and the move is kept.
    if size[0] < 2 || size[1] < 2 {
        return 1.0;
    }
    let floor = js_min(minimum, min_jacobian(data, delta, size, image, 0.0));
    if min_jacobian(data, delta, size, image, 1.0) >= floor {
        return 1.0;
    }
    let (mut low, mut high) = (0.0_f64, 1.0_f64);
    for _ in 0..12 {
        let mid = (low + high) / 2.0;
        if min_jacobian(data, delta, size, image, mid) >= floor {
            low = mid;
        } else {
            high = mid;
        }
    }
    low
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An identity map over a 4 x 4 grid of a 4 x 4 pixel image: every source position is its cell centre.
    fn identity() -> Vec<f32> {
        (0..16).flat_map(|i| [((i % 4) as f32 + 0.5) / 4.0, ((i / 4) as f32 + 0.5) / 4.0]).collect()
    }

    #[test]
    fn a_move_that_keeps_the_area_is_not_scaled_and_a_fold_is_cut_back() {
        let data = identity();
        let size = [4, 4];
        let image = [4.0, 4.0];
        assert_eq!(min_jacobian(&data, &vec![0.0; 32], size, image, 1.0), 1.0);
        assert_eq!(fold_free_scale(&data, &vec![0.0; 32], size, image, 0.25), 1.0);
        // Pushing cell 5 two pixels right (a Jacobian of -1 on its left edge) folds the map at scale 1.
        let mut delta = vec![0.0; 32];
        delta[5 * 2] = 2.0;
        let scale = fold_free_scale(&data, &delta, size, image, 0.25);
        assert!(scale > 0.0 && scale < 1.0, "{scale}");
        assert!(min_jacobian(&data, &delta, size, image, scale) >= 0.25);
        assert!(min_jacobian(&data, &delta, size, image, scale + 1.0 / 4096.0) < 0.25);
    }

    #[test]
    fn a_grid_without_a_cell_keeps_the_move() {
        assert_eq!(fold_free_scale(&[], &[], [0, 0], [4.0, 4.0], 0.25), 1.0);
        assert_eq!(fold_free_scale(&[0.5; 6], &[9.0; 6], [1, 3], [4.0, 4.0], 0.25), 1.0);
        assert_eq!(fold_free_scale(&[0.5; 6], &[9.0; 6], [3, 1], [4.0, 4.0], 0.25), 1.0);
    }

    /// NaN in the move: `Math.min` carries it, the comparison with 1 fails, and the bisection ends at 0 (`low` never moves).
    #[test]
    fn nan_moves_end_at_zero() {
        let mut delta = vec![0.0; 32];
        delta[0] = f64::NAN;
        assert_eq!(fold_free_scale(&identity(), &delta, [4, 4], [4.0, 4.0], 0.25), 0.0);
    }
}
