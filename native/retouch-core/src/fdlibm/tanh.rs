//! fdlibm `expm1` and `tanh`.

use super::{fma, hi, lo, words};

const O_THRESHOLD: f64 = 7.09782712893383973096e+02;
const LN2_HI: f64 = 6.93147180369123816490e-01;
const LN2_LO: f64 = 1.90821492927058770002e-10;
const INVLN2: f64 = 1.44269504088896338700e+00;
const Q1: f64 = -3.33333333333331316428e-02;
const Q2: f64 = 1.58730158725481460165e-03;
const Q3: f64 = -7.93650757867487942473e-05;
const Q4: f64 = 4.00821782732936239552e-06;
const Q5: f64 = -2.01099218183624371326e-07;

fn expm1(x: f64) -> f64 {
    let huge = 1.0e300;
    let tiny = 1.0e-300;
    let hx0 = hi(x);
    let xsb = hx0 as u32 & 0x80000000;
    let hx = hx0 as u32 & 0x7fffffff;
    let mut x = x;
    if hx >= 0x4043687a {
        if hx >= 0x40862e42 {
            if hx >= 0x7ff00000 {
                if ((hx & 0xfffff) | lo(x)) != 0 {
                    return x + x;
                }
                return if xsb == 0 { x } else { -1.0 };
            }
            if x > O_THRESHOLD {
                return huge * huge;
            }
        }
        if xsb != 0 && x + tiny < 0.0 {
            return tiny - 1.0;
        }
    }
    let k: i32;
    let mut cc = 0.0;
    if hx > 0x3fd62e42 {
        let (hi_, lo_);
        if hx < 0x3ff0a2b2 {
            if xsb == 0 {
                hi_ = x - LN2_HI;
                lo_ = LN2_LO;
                k = 1;
            } else {
                hi_ = x + LN2_HI;
                lo_ = -LN2_LO;
                k = -1;
            }
        } else {
            k = fma(INVLN2, x, if xsb == 0 { 0.5 } else { -0.5 }) as i32;
            let t = k as f64;
            hi_ = fma(-t, LN2_HI, x);
            lo_ = t * LN2_LO;
        }
        x = hi_ - lo_;
        cc = (hi_ - x) - lo_;
    } else if hx < 0x3c900000 {
        let t = huge + x;
        return x - (t - (huge + x));
    } else {
        k = 0;
    }
    let hfx = 0.5 * x;
    let hxs = x * hfx;
    let r1 = fma(hxs, fma(hxs, fma(hxs, fma(hxs, fma(hxs, Q5, Q4), Q3), Q2), Q1), 1.0);
    let t = fma(-r1, hfx, 3.0);
    let mut e = hxs * ((r1 - t) / fma(-x, t, 6.0));
    if k == 0 {
        return x - fma(x, e, -hxs);
    }
    let twopk = words((0x3ff00000 + (k << 20)) as u32, 0);
    e = fma(x, e - cc, -cc);
    e -= hxs;
    if k == -1 {
        return fma(0.5, x - e, -0.5);
    }
    if k == 1 {
        return if x < -0.25 { -2.0 * (e - (x + 0.5)) } else { fma(2.0, x - e, 1.0) };
    }
    if k <= -2 || k > 56 {
        let mut y = 1.0 - (e - x);
        if k == 1024 {
            y = y * 2.0 * 8.98846567431158e+307;
        } else {
            y *= twopk;
        }
        return y - 1.0;
    }
    if k < 20 {
        let t = words((0x3ff00000 - (0x200000 >> k)) as u32, 0);
        (t - (e - x)) * twopk
    } else {
        let t = words(((0x3ff - k) << 20) as u32, 0);
        ((x - (e + t)) + 1.0) * twopk
    }
}

/// V8 `Math.tanh`.
pub fn tanh(x: f64) -> f64 {
    let jx = hi(x);
    let ix = jx & 0x7fffffff;
    if ix >= 0x7ff00000 {
        return if jx >= 0 { 1.0 / x + 1.0 } else { 1.0 / x - 1.0 };
    }
    let z = if ix < 0x40360000 {
        if ix < 0x3e300000 && 1.0e300 + x > 1.0 {
            return x;
        }
        if ix >= 0x3ff00000 {
            let t = expm1(2.0 * x.abs());
            1.0 - 2.0 / (t + 2.0)
        } else {
            let t = expm1(-2.0 * x.abs());
            -t / (t + 2.0)
        }
    } else {
        1.0 - 1.0e-300
    };
    if jx >= 0 {
        z
    } else {
        -z
    }
}
