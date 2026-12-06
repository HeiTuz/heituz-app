//! Seeded input sets shared by the math tests; the rules must stay identical to `scripts/retouch-golden/mathVectors.mjs`.
#![allow(dead_code)]

pub const SAMPLES: usize = 100_000;
pub const EDGES: [f64; 18] = [
    0.0,
    -0.0,
    f64::INFINITY,
    f64::NEG_INFINITY,
    f64::NAN,
    5e-324,
    -5e-324,
    2.2250738585072014e-308,
    1.7976931348623157e308,
    -1.7976931348623157e308,
    1.0,
    -1.0,
    0.5,
    -0.5,
    2.0,
    -2.0,
    3.0,
    -3.0,
];
pub const ANGLE_SCALES: [f64; 15] = [1e-300, 1e-9, 1e-5, 0.7, 1.0, 2.4, 4.0, 7.0, 10.0, 100.0, 1e5, 1e9, 1e20, 1e100, 1e300];
pub const TANH_SCALES: [f64; 11] = [1e-300, 1e-9, 1e-5, 0.1, 0.5, 1.0, 3.0, 10.0, 22.0, 25.0, 100.0];
pub const ATAN_SCALES: [f64; 6] = [1e-300, 1e-5, 1.0, 100.0, 1e10, 1e300];
pub const POW_BASES: [f64; 6] = [1e-3, 1.0, 2.0, 10.0, 1e3, 1e100];
pub const POW_EXPONENTS: [f64; 6] = [0.5, 1.0, 4.0, 30.0, 300.0, 1100.0];
pub fn lcg(seed: u32) -> impl FnMut() -> f64 {
    let mut state = seed;
    move || {
        state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        state as f64 / 4294967296.0
    }
}

pub fn from_words(hi: u32, lo: u32) -> f64 {
    f64::from_bits(((hi as u64) << 32) | lo as u64)
}

/// Every biased exponent 0..=2046 (subnormals to the largest finite) three times (zero, random, random negative mantissa),
/// then each single-bit subnormal with both signs.
pub fn exponent_sweep(seed: u32) -> Vec<f64> {
    let mut next = lcg(seed);
    let mut out = Vec::new();
    for ef in 0..=2046u32 {
        for v in 0..3 {
            let (m_hi, m_lo) = if v == 0 {
                (0, 0)
            } else {
                let m_hi = (next() * 1048576.0).floor() as u32;
                (m_hi, (next() * 4294967296.0).floor() as u32)
            };
            out.push(from_words(if v == 2 { 0x8000_0000 } else { 0 } | (ef << 20) | m_hi, m_lo));
        }
    }
    for j in 0..52u32 {
        let (hi, lo) = if j >= 32 { (1u32 << (j - 32), 0) } else { (0, 1u32 << j) };
        out.push(from_words(hi, lo));
        out.push(from_words(0x8000_0000 | hi, lo));
    }
    out
}

/// k * pi/2 and its two neighbouring doubles for k = 1..=256 and k = 2^j, 3 * 2^j (j up to 1023).
pub fn near_multiples() -> Vec<f64> {
    let mut out = Vec::new();
    let mut push3 = |x: f64| out.extend([x, f64::from_bits(x.to_bits() + 1), f64::from_bits(x.to_bits() - 1)]);
    for k in 1..=256 {
        push3(k as f64 * 1.5707963267948966);
    }
    for j in 0..=1023u32 {
        for m in [1.0, 3.0] {
            push3(m * from_words((0x3ff + j) << 20, 0) * 1.5707963267948966);
        }
    }
    out
}

pub fn unary_inputs(seed: u32, scales: &[f64]) -> Vec<f64> {
    let mut next = lcg(seed);
    let mut out = EDGES.to_vec();
    for i in 0..SAMPLES {
        if i % 8 == 0 {
            let k = (next() * 4194304.0).floor();
            let sign = if next() < 0.5 { -1.0 } else { 1.0 };
            out.push(k * 1.5707963267948966 * sign);
        } else {
            out.push((next() - 0.5) * 2.0 * scales[i % scales.len()]);
        }
    }
    out.extend(exponent_sweep(seed ^ 0x9e37_79b9));
    out.extend(near_multiples());
    out
}

pub fn sin_inputs() -> Vec<f64> {
    unary_inputs(0x51a51a, &ANGLE_SCALES)
}

pub fn cos_inputs() -> Vec<f64> {
    unary_inputs(0xc05c05, &ANGLE_SCALES)
}

pub fn tanh_inputs() -> Vec<f64> {
    unary_inputs(0x7a4a7a, &TANH_SCALES)
}

pub fn atan2_inputs() -> Vec<(f64, f64)> {
    let mut next = lcg(0xa7a2a7);
    let mut out: Vec<(f64, f64)> = EDGES.iter().flat_map(|&y| EDGES.iter().map(move |&x| (y, x))).collect();
    for i in 0..SAMPLES {
        let y = (next() - 0.5) * 2.0 * ATAN_SCALES[i % 6];
        let x = (next() - 0.5) * 2.0 * ATAN_SCALES[(i / 6) % 6];
        out.push((y, x));
    }
    let a = exponent_sweep(0xa7a2a7 ^ 0x9e37_79b9);
    let b = exponent_sweep(0xa7a2a7 ^ 0x9e37_79b9 ^ 0x55aa_55aa);
    out.extend((0..a.len()).map(|i| (a[i], b[(i * 37 + 11) % b.len()])));
    out
}

pub fn pow_inputs() -> Vec<(f64, f64)> {
    let mut next = lcg(0x90a90a);
    let mut out: Vec<(f64, f64)> = EDGES.iter().flat_map(|&x| EDGES.iter().map(move |&y| (x, y))).collect();
    for i in 0..SAMPLES {
        match i % 4 {
            0 | 1 => {
                let x = next() * POW_BASES[i % 6];
                let y = (next() - 0.5) * 2.0 * POW_EXPONENTS[(i / 6) % 6];
                out.push((x, y));
            }
            2 => {
                let x = -next() * 10.0;
                let y = ((next() - 0.5) * 80.0).floor();
                out.push((x, y));
            }
            _ => {
                let x = 1.0 + (next() - 0.5) * 1e-6;
                let y = (next() - 0.5) * 2e7;
                out.push((x, y));
            }
        }
    }
    out
}

pub fn hypot_inputs() -> Vec<(f64, f64)> {
    let scales = [1.0, 1e-3, 1e10, 1e-200];
    let mut state: u32 = 0x1234_5678;
    let mut next = || {
        state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        state as f64 / 4294967296.0
    };
    (0..200_000)
        .map(|i| {
            let scale = scales[i % 4];
            let x = (next() - 0.5) * 3000.0 * scale;
            let y = (next() - 0.5) * 3000.0 * scale;
            (x, y)
        })
        .collect()
}

