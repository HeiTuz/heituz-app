//! fdlibm `sin`, `cos`, `atan2`, `tanh` and `pow` in the shape V8 uses (`src/base/ieee754.cc`) (plan 3.4, R4).
//! Reference is uncontracted fdlibm, bit-identical on every Rust target. V8 results differ per build (Node arm64 contracts with
//! FMA; Electron uses another implementation), so functions are checked against V8 within 1 ulp and maps are checked
//! bit-for-bit against the TypeScript engine. Feature `v8-arm64-fma` reproduces Node arm64 exactly, for diagnosis only.
//! Checks: `tests/js_math.rs` and `scripts/retouch-golden/mathVectors.mjs`.
#![allow(clippy::excessive_precision, clippy::unreadable_literal)]

mod atan;
mod pow;
mod rem_pio2;
mod tanh;
mod trig;

pub use atan::atan2;
pub use pow::pow;
pub use tanh::tanh;
pub use trig::{cos, sin};

fn hi(x: f64) -> i32 {
    (x.to_bits() >> 32) as i32
}

fn lo(x: f64) -> u32 {
    x.to_bits() as u32
}

fn words(h: u32, l: u32) -> f64 {
    f64::from_bits(((h as u64) << 32) | l as u64)
}

fn with_hi(x: f64, h: u32) -> f64 {
    words(h, lo(x))
}

fn with_lo(x: f64, l: u32) -> f64 {
    words(hi(x) as u32, l)
}

/// `a * b + c`, rounded twice. Each `fma` marks a site that clang fuses under `-ffp-contract=on` (Node arm64 V8); only the feature
/// `v8-arm64-fma` fuses it, with `mul_add` (exact on every target), to reproduce that build.
fn fma(a: f64, b: f64, c: f64) -> f64 {
    if cfg!(feature = "v8-arm64-fma") { a.mul_add(b, c) } else { a * b + c }
}

fn c(bits: u64) -> f64 {
    f64::from_bits(bits)
}

/// Exact `x * 2^n` (fdlibm `scalbn`).
fn scalbn(mut x: f64, mut n: i32) -> f64 {
    let p1023 = c(0x7fe0000000000000);
    let m1022 = c(0x0010000000000000) * c(0x4340000000000000); // 2^-1022 * 2^53
    if n > 1023 {
        x *= p1023;
        n -= 1023;
        if n > 1023 {
            x *= p1023;
            n -= 1023;
            if n > 1023 {
                n = 1023;
            }
        }
    } else if n < -1022 {
        x *= m1022;
        n += 1022 - 53;
        if n < -1022 {
            x *= m1022;
            n += 1022 - 53;
            if n < -1022 {
                n = -1022;
            }
        }
    }
    x * c(((0x3ff + n) as u64) << 52)
}
