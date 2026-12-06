//! The fold guard of the face stages (face/foldGuard.ts): when the face edit makes the map fold, the whole face displacement is eased
//! towards the map from before it by one uniform gain. The gain is the TypeScript's repeated subtraction (`gain -= GAIN_STEP`), never
//! `1 - k * GAIN_STEP`: only the first rung matches that formula, and the gain is reported as f64.

use crate::js::js_min;

const MIN_JACOBIAN: f64 = 0.25;
const GAIN_STEP: f64 = 0.05;

/// Lowest determinant of the central-difference Jacobian over the interior cells (the edge rows and columns are skipped).
fn min_jacobian(map: &[f32], width: usize, height: usize) -> f64 {
    let at = |px: usize, py: usize, axis: usize| map[(py * width + px) * 2 + axis] as f64;
    let (w, h) = (width as f64, height as f64);
    let mut lowest = f64::INFINITY;
    for y in 1..height.saturating_sub(1) {
        for x in 1..width.saturating_sub(1) {
            let xx = (at(x + 1, y, 0) - at(x - 1, y, 0)) * w / 2.0;
            let xy = (at(x, y + 1, 0) - at(x, y - 1, 0)) * h / 2.0;
            let yx = (at(x + 1, y, 1) - at(x - 1, y, 1)) * w / 2.0;
            let yy = (at(x, y + 1, 1) - at(x, y - 1, 1)) * h / 2.0;
            lowest = js_min(lowest, xx * yy - xy * yx);
        }
    }
    lowest
}

/// `relaxFolds`: returns the gain kept, 1 when nothing was eased (a map already above the limit stays byte-identical), a value in (0, 1) when
/// the face effect was scaled down to that fraction, and 0 when no gain was safe and the whole face effect was dropped.
pub fn relax_folds(data: &mut [f32], before: &[f32], width: usize, height: usize) -> f64 {
    let limit = js_min(MIN_JACOBIAN, min_jacobian(before, width, height));
    if min_jacobian(data, width, height) >= limit {
        return 1.0;
    }
    let target = data.to_vec();
    let mut gain = 1.0 - GAIN_STEP;
    while gain > 0.0 {
        for i in 0..data.len() {
            data[i] = (before[i] as f64 + (target[i] as f64 - before[i] as f64) * gain) as f32;
        }
        if min_jacobian(data, width, height) >= limit {
            return if gain < GAIN_STEP / 2.0 { 0.0 } else { gain };
        }
        gain -= GAIN_STEP;
    }
    data.copy_from_slice(before);
    0.0
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The gains the loop tries, in order: Node 26 `let g = 1; for (g = 1 - 0.05; g > 0; g -= 0.05) out.push(g)` as f64 bits
    /// (`node -e '... new BigUint64Array(new Float64Array(out).buffer) ...'`). Eighteen of the 19 differ from `1 - k * 0.05`.
    const LADDER: [u64; 19] = [
        0x3fee666666666666, 0x3feccccccccccccc, 0x3feb333333333332, 0x3fe9999999999998, 0x3fe7fffffffffffe, 0x3fe6666666666664, 0x3fe4ccccccccccca,
        0x3fe3333333333330, 0x3fe1999999999996, 0x3fdffffffffffff9, 0x3fdcccccccccccc6, 0x3fd9999999999993, 0x3fd6666666666660, 0x3fd333333333332d,
        0x3fcffffffffffff4, 0x3fc999999999998e, 0x3fc3333333333328, 0x3fb9999999999983, 0x3fa999999999996c,
    ];

    /// An identity map 8 x 8: x grows with the column, y with the row, over 0..1; its Jacobian is (8 / 7)^2 everywhere.
    fn identity() -> Vec<f32> {
        (0..64).flat_map(|i| [(i % 8) as f32 / 7.0, (i / 8) as f32 / 7.0]).collect()
    }

    #[test]
    fn accepts_the_full_edit_and_first_rung_at_the_exact_limit() {
        let map = |x_step: f32| -> Vec<f32> {
            (0..16).flat_map(|i| [(i % 4) as f32 * x_step, (i / 4) as f32 / 4.0]).collect()
        };
        let before = map(1.25);
        let at_limit = map(0.0625);
        assert_eq!(min_jacobian(&at_limit, 4, 4), 0.25);

        let mut full = at_limit.clone();
        assert_eq!(relax_folds(&mut full, &before, 4, 4), 1.0);
        assert_eq!(full, at_limit);

        // After f32 rounding, keeping 95% of the squeeze leaves exactly 1/16 per column.
        let mut folded = map(0.0);
        assert_eq!(relax_folds(&mut folded, &before, 4, 4), 0.95);
        assert_eq!(folded, at_limit);
    }

    /// `before` with its x squeezed by `c * x` at full gain: at gain g the Jacobian is (8 / 7)^2 * (1 - c * g), so the first rung of the ladder
    /// that clears the limit 0.25 is the first one at or under `threshold`.
    fn squeezed(before: &[f32], threshold: f64) -> Vec<f32> {
        let u = MIN_JACOBIAN / (64.0 / 49.0);
        let c = (1.0 - u) / threshold;
        let mut data = before.to_vec();
        for cell in data.chunks_exact_mut(2) {
            cell[0] = (cell[0] as f64 * (1.0 - c)) as f32;
        }
        data
    }

    /// The gains the loop tries are the repeated subtraction (19 of them), and each rung comes back bit for bit when it is the first to clear
    /// the limit.
    #[test]
    fn the_gain_is_the_repeated_subtraction_ladder() {
        let before = identity();
        for (k, bits) in LADDER.iter().enumerate() {
            let rung = f64::from_bits(*bits);
            let mut data = squeezed(&before, rung + 0.01);
            let kept = relax_folds(&mut data, &before, 8, 8);
            assert_eq!(kept.to_bits(), *bits, "rung {k}: {kept}");
            assert!(min_jacobian(&data, 8, 8) >= MIN_JACOBIAN);
        }
        let mut tried = Vec::new();
        let mut gain = 1.0 - GAIN_STEP;
        while gain > 0.0 {
            tried.push(gain.to_bits());
            gain -= GAIN_STEP;
        }
        assert_eq!(tried, LADDER);
    }

    /// No rung of the ladder is safe: the face effect is dropped, the map is the one from before it and the gain is 0. A map that does not
    /// fold is left alone and gains 1.
    #[test]
    fn no_safe_gain_drops_the_edit_and_a_safe_map_is_untouched() {
        let before = identity();
        let mut data = squeezed(&before, 0.01);
        assert_eq!(relax_folds(&mut data, &before, 8, 8), 0.0);
        assert_eq!(data, before);
        let mut fine = squeezed(&before, 4.0);
        let same = fine.clone();
        assert_eq!(relax_folds(&mut fine, &before, 8, 8), 1.0);
        assert_eq!(fine, same);
    }

    /// The limit is the lower of 0.25 and the Jacobian the map already had, so a map that folded before is not eased for staying folded.
    #[test]
    fn a_map_already_below_the_limit_is_measured_against_itself() {
        let mut before = identity();
        before.chunks_exact_mut(2).for_each(|cell| cell[0] *= 0.15); // Jacobian (8 / 7)^2 * 0.15 = 0.196 everywhere, below 0.25
        let mut data = before.clone();
        data.chunks_exact_mut(2).for_each(|cell| cell[0] *= 1.12); // Jacobian 0.22: still below 0.25, but not below what the map had
        let same = data.clone();
        assert!(min_jacobian(&data, 8, 8) < MIN_JACOBIAN);
        assert_eq!(relax_folds(&mut data, &before, 8, 8), 1.0);
        assert_eq!(data, same);
    }
}
