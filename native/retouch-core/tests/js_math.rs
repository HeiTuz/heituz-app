//! Checks `js` against V8 results. The reference for the transcendental functions is uncontracted fdlibm, bit-identical on every
//! target; V8's own results differ per build, so they are pinned by a self hash and bounded against V8 in ulps (`tests/v8_ulp.rs`).
//! The hashes of `hypot` and of the `v8-arm64-fma` tests come from `scripts/retouch-golden/mathVectors.mjs` (Node 26 on macOS arm64);
//! keep every input generator here identical to the one there.
mod common;
use common::{atan2_inputs, cos_inputs, hypot_inputs, sin_inputs, tanh_inputs};
use retouch_core::js::{js_atan2, js_cos, js_hypot, js_max, js_min, js_pow, js_round, js_sin, js_tanh};

const HYPOT_SHA256: &str = "7181de5c2502e3dad071c2e3547c605080eb1eec7c361e33a701b472c3010dfe";
/// Node arm64 V8 hashes, reproduced only with the feature `v8-arm64-fma` (diagnosis of "math difference or port bug").
#[cfg(feature = "v8-arm64-fma")]
mod v8_arm64 {
    pub const SIN_SHA256: &str = "d00663c335dc261820d32427d708b71410567e58e1fec49f37bb4a5bcdf02fec";
    pub const COS_SHA256: &str = "8e67f9d41409ee93476c8aa21d279563864603ea8a051090f25d1d260e071ab9";
    pub const TANH_SHA256: &str = "9d1bf1e375815195ae8a7f106b0599eebe596dde42a78803022c6c5164c0b011";
    pub const ATAN2_SHA256: &str = "51fd5693db60390ba245b86b35b2c191c1b34965ecb1342ccd9070b2af5d4491";
}

/// Hashes of this crate's own uncontracted output (taken from Rust, not from V8). They only guard against a result changing on
/// some target or after a refactor; they say nothing about V8.
#[cfg(not(feature = "v8-arm64-fma"))]
mod own {
    pub const SIN_SHA256: &str = "9c894f32126d8cfa16d8b82fedc1ee9f7a0c2c1448988f43c8cbd3a42ad806ee";
    pub const COS_SHA256: &str = "8c713c014ad8fc47c893766fc319841c2a469dca2471149f60ab4f65389f8279";
    pub const TANH_SHA256: &str = "21ccd453cc2ee2684840c86b0717b7dbb3185fb617da49ba99d4b7e701d5e673";
    pub const ATAN2_SHA256: &str = "9e099f15aa1d17de027cb96625303c9b359b2780bd984dc88b0b10a7685faf24";
    pub const POW_SHA256: &str = "8b2d64cd780bfad5be7331fe2596b7606cb71e63ccf7f720680bd5dfca69f368";
}

/// sha256 of the values as little-endian f64, NaN written as the canonical quiet NaN (as the JS side does).
fn hash_values(values: impl Iterator<Item = f64>) -> String {
    let mut bytes = Vec::new();
    for v in values {
        let v = if v.is_nan() { f64::from_bits(0x7ff8_0000_0000_0000) } else { v };
        bytes.extend_from_slice(&v.to_le_bytes());
    }
    sha256_hex(&bytes)
}

fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];
    let mut msg = data.to_vec();
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&((data.len() as u64) * 8).to_be_bytes());
    for block in msg.chunks(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([block[4 * i], block[4 * i + 1], block[4 * i + 2], block[4 * i + 3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let mut v = h;
        for i in 0..64 {
            let s1 = v[4].rotate_right(6) ^ v[4].rotate_right(11) ^ v[4].rotate_right(25);
            let ch = (v[4] & v[5]) ^ (!v[4] & v[6]);
            let t1 = v[7].wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = v[0].rotate_right(2) ^ v[0].rotate_right(13) ^ v[0].rotate_right(22);
            let maj = (v[0] & v[1]) ^ (v[0] & v[2]) ^ (v[1] & v[2]);
            let t2 = s0.wrapping_add(maj);
            v = [t1.wrapping_add(t2), v[0], v[1], v[2], v[3].wrapping_add(t1), v[4], v[5], v[6]];
        }
        for i in 0..8 {
            h[i] = h[i].wrapping_add(v[i]);
        }
    }
    h.iter().map(|x| format!("{x:08x}")).collect()
}

fn bits(x: f64) -> u64 {
    x.to_bits()
}

#[test]
fn sha256_known_answer() {
    assert_eq!(sha256_hex(b"abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
}

#[test]
fn hypot_matches_v8_over_seeded_pairs() {
    let mut bytes = Vec::with_capacity(200_000 * 8);
    for (x, y) in hypot_inputs() {
        bytes.extend_from_slice(&js_hypot(x, y).to_le_bytes());
    }
    assert_eq!(sha256_hex(&bytes), HYPOT_SHA256);
}

#[test]
fn hypot_edges() {
    let inf = f64::INFINITY;
    assert_eq!(bits(js_hypot(inf, f64::NAN)), bits(inf));
    assert_eq!(bits(js_hypot(f64::NAN, -inf)), bits(inf));
    assert!(js_hypot(f64::NAN, 1.0).is_nan());
    assert_eq!(bits(js_hypot(-0.0, 0.0)), bits(0.0));
    assert_eq!(bits(js_hypot(3.0, 4.0)), bits(5.0));
    assert_eq!(bits(js_hypot(1e-320, 0.0)), 0x0000_0000_0000_07e8);
}

#[test]
fn round_matches_v8_edges() {
    let cases: [(f64, u64); 11] = [
        (0.49999999999999994, 0x0000000000000000),
        (0.5, 0x3ff0000000000000),
        (-0.5, 0x8000000000000000),
        (-0.4, 0x8000000000000000),
        (0.0, 0x0000000000000000),
        (-0.0, 0x8000000000000000),
        (1.5, 0x4000000000000000),
        (-1.5, 0xbff0000000000000),
        (-2.5, 0xc000000000000000),
        (4503599627370495.5, 0x4330000000000000),
        (-4503599627370495.5, 0xc32ffffffffffffe),
    ];
    for (x, want) in cases {
        assert_eq!(bits(js_round(x)), want, "round({x:?})");
    }
    assert!(js_round(f64::NAN).is_nan());
    assert_eq!(js_round(f64::INFINITY), f64::INFINITY);
    assert_eq!(js_round(f64::NEG_INFINITY), f64::NEG_INFINITY);
}

#[test]
fn min_max_match_v8_edges() {
    let nan = f64::NAN;
    // (a, b, min bits, max bits) from V8
    let cases: [(f64, f64, u64, u64); 6] = [
        (0.0, -0.0, 0x8000000000000000, 0x0000000000000000),
        (-0.0, 0.0, 0x8000000000000000, 0x0000000000000000),
        (-0.0, -0.0, 0x8000000000000000, 0x8000000000000000),
        (0.0, 0.0, 0x0000000000000000, 0x0000000000000000),
        (1.0, 2.0, 0x3ff0000000000000, 0x4000000000000000),
        (-1.0, -2.0, 0xc000000000000000, 0xbff0000000000000),
    ];
    for (a, b, mn, mx) in cases {
        assert_eq!(bits(js_min(a, b)), mn, "min({a:?},{b:?})");
        assert_eq!(bits(js_max(a, b)), mx, "max({a:?},{b:?})");
    }
    for (a, b) in [(nan, 1.0), (1.0, nan), (f64::INFINITY, nan)] {
        assert!(js_min(a, b).is_nan() && js_max(a, b).is_nan());
    }
}

#[cfg(feature = "v8-arm64-fma")]
#[test]
fn sin_matches_node_arm64_over_seeded_inputs() {
    assert_eq!(hash_values(sin_inputs().into_iter().map(js_sin)), v8_arm64::SIN_SHA256);
}

#[cfg(feature = "v8-arm64-fma")]
#[test]
fn cos_matches_node_arm64_over_seeded_inputs() {
    assert_eq!(hash_values(cos_inputs().into_iter().map(js_cos)), v8_arm64::COS_SHA256);
}

#[cfg(feature = "v8-arm64-fma")]
#[test]
fn tanh_matches_node_arm64_over_seeded_inputs() {
    assert_eq!(hash_values(tanh_inputs().into_iter().map(js_tanh)), v8_arm64::TANH_SHA256);
}

#[cfg(feature = "v8-arm64-fma")]
#[test]
fn atan2_matches_node_arm64_over_seeded_inputs() {
    assert_eq!(hash_values(atan2_inputs().into_iter().map(|(y, x)| js_atan2(y, x))), v8_arm64::ATAN2_SHA256);
}

// Cross-target determinism guard: the same input set must give the same bits on every target (iOS, Android, wasm, host).
#[cfg(not(feature = "v8-arm64-fma"))]
#[test]
fn own_output_hashes_are_pinned() {
    assert_eq!(hash_values(sin_inputs().into_iter().map(js_sin)), own::SIN_SHA256, "sin");
    assert_eq!(hash_values(cos_inputs().into_iter().map(js_cos)), own::COS_SHA256, "cos");
    assert_eq!(hash_values(tanh_inputs().into_iter().map(js_tanh)), own::TANH_SHA256, "tanh");
    assert_eq!(hash_values(atan2_inputs().into_iter().map(|(y, x)| js_atan2(y, x))), own::ATAN2_SHA256, "atan2");
    assert_eq!(hash_values(common::pow_inputs().into_iter().map(|(x, y)| js_pow(x, y))), own::POW_SHA256, "pow");
}

#[test]
fn pow_follows_es_edge_rules() {
    let nan = f64::NAN;
    for (x, y) in [(1.0, nan), (1.0, f64::INFINITY), (-1.0, f64::NEG_INFINITY), (nan, 1.0), (-2.0, 0.5)] {
        assert!(js_pow(x, y).is_nan(), "pow({x:?},{y:?})");
    }
    assert_eq!(js_pow(nan, 0.0), 1.0);
    assert_eq!(js_pow(-0.0, -3.0), f64::NEG_INFINITY);
    assert_eq!(js_pow(2.0, 10.0), 1024.0);
    assert_eq!(js_pow(-1.1508105997927487, 2.0).to_bits(), (-1.1508105997927487f64 * -1.1508105997927487).to_bits());
}

/// Engine code must not reach platform libm or fused multiply-add (plan 3.4): only `fdlibm/mod.rs` may use `mul_add`,
/// and nothing under `src/` calls the std transcendental functions, as a method (`x.sin()`) or by path (`f64::sin(x)`).
/// `sqrt` and `floor` are exact and allowed.
#[test]
fn engine_source_avoids_platform_libm() {
    const MATH: [&str; 24] = [
        "sin", "cos", "tan", "asin", "acos", "atan", "atan2", "sinh", "cosh", "tanh", "asinh", "acosh", "atanh", "exp", "exp2",
        "exp_m1", "ln", "log", "log2", "log10", "ln_1p", "powf", "powi", "cbrt",
    ];
    // `.min(` and `.max(` stay allowed (integers); the f64 ones must go through `js_min` and `js_max`.
    const METHOD_ONLY: [&str; 3] = ["hypot", "sin_cos", "round"];
    const PATH_ONLY: [&str; 2] = ["min", "max"];
    let mut needles = vec!["fast-math".to_string()];
    for name in MATH.iter().chain(&METHOD_ONLY) {
        needles.push(format!(".{name}("));
        needles.extend(["f64", "f32"].map(|ty| format!("{ty}::{name}(")));
    }
    for name in PATH_ONLY {
        needles.extend(["f64", "f32"].map(|ty| format!("{ty}::{name}(")));
    }
    let mut stack = vec![std::path::PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/src"))];
    let mut checked = 0;
    while let Some(path) = stack.pop() {
        if path.is_dir() {
            stack.extend(std::fs::read_dir(&path).unwrap().map(|e| e.unwrap().path()));
            continue;
        }
        if path.extension().and_then(|e| e.to_str()) != Some("rs") {
            continue;
        }
        checked += 1;
        let text = std::fs::read_to_string(&path).unwrap();
        let fma_home = path.ends_with("fdlibm/mod.rs");
        for (n, line) in text.lines().enumerate() {
            let code = line.split("//").next().unwrap();
            for needle in &needles {
                assert!(!code.contains(needle.as_str()), "{}:{} calls {needle}", path.display(), n + 1);
            }
            // the `libm` crate, but not `fdlibm::` (a path segment that merely ends in it)
            for (at, _) in code.match_indices("libm::") {
                let inside_longer_name = code[..at].ends_with(|ch: char| ch.is_alphanumeric() || ch == '_');
                assert!(inside_longer_name, "{}:{} uses the libm crate", path.display(), n + 1);
            }
            if !fma_home {
                assert!(!code.contains("mul_add"), "{}:{} uses mul_add", path.display(), n + 1);
            }
        }
    }
    assert!(checked > 5, "scanned only {checked} files");
}
