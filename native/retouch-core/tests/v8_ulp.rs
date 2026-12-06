//! Bounds the fdlibm port against V8 in ulps (V8 results differ per build, so this is not a hash test).
//! Ignored by default: it needs the V8 dump, and it fails when the dump is missing instead of passing silently.
//!   node scripts/retouch-golden/mathVectors.mjs --dump native/retouch-core/target/v8-dump
//!   scripts/isolated.sh cargo test --offline --manifest-path native/retouch-core/Cargo.toml --test v8_ulp -- --ignored --nocapture
mod common;
use common::{atan2_inputs, cos_inputs, pow_inputs, sin_inputs, tanh_inputs};
use retouch_core::js::{js_atan2, js_cos, js_pow, js_sin, js_tanh};

// Share of results that may differ from V8 at all, in parts per million: about twice the measured 0.48%, 0.29%, 0.03%, 0.02%, 8.5%.
const SIN_PPM: usize = 9_600;
const COS_PPM: usize = 5_800;
const TANH_PPM: usize = 600;
const ATAN2_PPM: usize = 400;
const POW_PPM: usize = 170_000;

/// Where `node scripts/retouch-golden/mathVectors.mjs --dump native/retouch-core/target/v8-dump` writes the V8 results (not committed).
const V8_DUMP_DIR: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/target/v8-dump");

fn read_dump(file: &str) -> Vec<f64> {
    let path = format!("{V8_DUMP_DIR}/{file}");
    let bytes = std::fs::read(&path)
        .unwrap_or_else(|e| panic!("{path}: {e}; create it with `node scripts/retouch-golden/mathVectors.mjs --dump native/retouch-core/target/v8-dump`"));
    bytes.chunks_exact(8).map(|c| f64::from_le_bytes(c.try_into().unwrap())).collect()
}

/// Position on the number line in ulps, with -0 and +0 both at 0.
fn ulp_key(x: f64) -> i64 {
    let magnitude = (x.to_bits() & 0x7fff_ffff_ffff_ffff) as i64;
    if x.is_sign_negative() { -magnitude } else { magnitude }
}

/// Distance to the V8 result in ulps. NaN must meet NaN, and infinities and zeros (with their sign) must match bit for bit.
fn ulp_distance(ours: f64, v8: f64) -> u64 {
    if ours.is_nan() || v8.is_nan() {
        return if ours.is_nan() && v8.is_nan() { 0 } else { u64::MAX };
    }
    let special = |x: f64| x.is_infinite() || x == 0.0;
    if special(ours) || special(v8) {
        return if ours.to_bits() == v8.to_bits() { 0 } else { u64::MAX };
    }
    ulp_key(ours).abs_diff(ulp_key(v8))
}

/// Compares `ours` with the V8 dump of `name`: no result may be more than `max_ulp` away, and the share of results that differ at all
/// must stay at or below `max_mismatch_ppm` (so a regression that is merely "within 1 ulp" everywhere still shows up).
fn check_against_v8(name: &str, inputs: &[f64], ours: &[f64], max_ulp: u64, max_mismatch_ppm: usize) {
    let canon = |v: &f64| if v.is_nan() { f64::NAN.to_bits() } else { v.to_bits() };
    let dumped_inputs = read_dump(&format!("{name}.in.f64"));
    assert!(dumped_inputs.iter().map(canon).eq(inputs.iter().map(canon)), "{name}: dump inputs differ from the generators");
    let v8 = read_dump(&format!("{name}.out.f64"));
    assert_eq!(v8.len(), ours.len(), "{name}: result count");
    let (mut mismatched, mut worst) = (0usize, 0u64);
    for (i, (&o, &v)) in ours.iter().zip(&v8).enumerate() {
        let d = ulp_distance(o, v);
        mismatched += (d != 0) as usize;
        worst = worst.max(d);
        assert!(d <= max_ulp, "{name}[{i}]: ours {o:e} ({:#018x}) v8 {v:e} ({:#018x}), {d} ulp", o.to_bits(), v.to_bits());
    }
    let ppm = mismatched * 1_000_000 / ours.len();
    println!("{name}: {mismatched}/{} differ ({:.3}%), max {worst} ulp", ours.len(), mismatched as f64 * 100.0 / ours.len() as f64);
    assert!(ppm <= max_mismatch_ppm, "{name}: {ppm} ppm differ, limit {max_mismatch_ppm}");
}

#[test]
#[ignore = "needs the V8 dump, see the file header"]
fn v8_ulp_sin() {
    let inputs = sin_inputs();
    check_against_v8("sin", &inputs, &inputs.iter().map(|&x| js_sin(x)).collect::<Vec<_>>(), 1, SIN_PPM);
}

#[test]
#[ignore = "needs the V8 dump, see the file header"]
fn v8_ulp_cos() {
    let inputs = cos_inputs();
    check_against_v8("cos", &inputs, &inputs.iter().map(|&x| js_cos(x)).collect::<Vec<_>>(), 1, COS_PPM);
}

#[test]
#[ignore = "needs the V8 dump, see the file header"]
fn v8_ulp_tanh() {
    let inputs = tanh_inputs();
    check_against_v8("tanh", &inputs, &inputs.iter().map(|&x| js_tanh(x)).collect::<Vec<_>>(), 3, TANH_PPM);
}

#[test]
#[ignore = "needs the V8 dump, see the file header"]
fn v8_ulp_atan2() {
    let pairs = atan2_inputs();
    let flat: Vec<f64> = pairs.iter().flat_map(|&(y, x)| [y, x]).collect();
    check_against_v8("atan2", &flat, &pairs.iter().map(|&(y, x)| js_atan2(y, x)).collect::<Vec<_>>(), 1, ATAN2_PPM);
}

// V8's `**` is the platform `std::pow` (Apple libm here), so pow is only held to 1 ulp.
#[test]
#[ignore = "needs the V8 dump, see the file header"]
fn v8_ulp_pow() {
    let pairs = pow_inputs();
    let flat: Vec<f64> = pairs.iter().flat_map(|&(x, y)| [x, y]).collect();
    check_against_v8("pow", &flat, &pairs.iter().map(|&(x, y)| js_pow(x, y)).collect::<Vec<_>>(), 1, POW_PPM);
}
