//! V8 `Math.*` semantics that differ from Rust's std (plan 3.4).

/// V8 `Math.hypot` for two arguments: divide by the max, Kahan-sum the squares, `sqrt(sum) * max`.
pub fn js_hypot(x: f64, y: f64) -> f64 {
    if x.is_infinite() || y.is_infinite() {
        return f64::INFINITY;
    }
    if x.is_nan() || y.is_nan() {
        return f64::NAN;
    }
    let (ax, ay) = (x.abs(), y.abs());
    let max = if ax > ay { ax } else { ay };
    if max == 0.0 {
        return 0.0;
    }
    let mut sum = 0.0_f64;
    let mut compensation = 0.0_f64;
    for a in [ax, ay] {
        let n = a / max;
        let summand = n * n - compensation;
        let preliminary = sum + summand;
        compensation = (preliminary - sum) - summand;
        sum = preliminary;
    }
    sum.sqrt() * max
}

/// V8 `Math.round`: ties go toward +infinity, a negative input that rounds to zero gives -0.
pub fn js_round(x: f64) -> f64 {
    let f = x.floor();
    let r = if x - f >= 0.5 { f + 1.0 } else { f };
    if r == 0.0 && x < 0.0 {
        -0.0
    } else {
        r
    }
}

/// V8 `Math.min`: NaN propagates and -0 is below +0.
pub fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a == 0.0 && b == 0.0 {
        if a.is_sign_negative() { a } else { b }
    } else if a < b {
        a
    } else {
        b
    }
}

/// V8 `Math.max`: NaN propagates and +0 is above -0.
pub fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a == 0.0 && b == 0.0 {
        if a.is_sign_negative() { b } else { a }
    } else if a > b {
        a
    } else {
        b
    }
}

/// `Math.sin`, `Math.cos`, `Math.atan2` and `Math.tanh` from uncontracted fdlibm (plan 3.4, R4): the same bits on every target and
/// within 1 ulp of V8 (`tanh` within 3), whose own results differ per build. Maps stay bit-equal because values are stored as f32.
/// `js_pow` is the fdlibm `pow`, not V8's `**`: V8's default `**` is the platform `std::pow` (`--use-std-math-pow`), so it is
/// within 1 ulp of V8, not bit-equal. Engine code does not call it yet.
pub use crate::fdlibm::{atan2 as js_atan2, cos as js_cos, pow as js_pow, sin as js_sin, tanh as js_tanh};
