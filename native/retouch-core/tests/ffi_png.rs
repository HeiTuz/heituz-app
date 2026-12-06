//! htr_encode_png (plan 8.2 V4 save encoding): the boundary checks, the canvas color roundtrip and
//! the byte contract on small synthetic inputs. The default suite generates its inputs and needs no
//! packed files. The four real save cases run as ignored tests on the packed golden data
//! (output/retouch-golden/save, scripts/retouch-golden/packSaveV4.mjs), the same explicitly-ignored
//! pattern as S1, with the run receipt recorded separately:
//!   cargo test --manifest-path native/retouch-core/Cargo.toml --test ffi_png -- --ignored
//! The alpha.py expectations were produced by exports/v4/encoder-comparison/alpha.py on the same
//! inputs (2026-11-27).
use std::ptr::{null, null_mut};

// the shared skin fixtures carry their own unused-item surface in this suite
#[allow(dead_code)]
mod support;
use retouch_core::skin;
use support::skin_golden::{sha256_hex, REPO_ROOT};

use retouch_core::ffi::*;
use retouch_core::png as core_png;

/// The generated input of saveCasesV4.mjs buildSyntheticSaveRgba: channel gradients, xorshift32
/// noise on blue, alpha rows 0/128/255. The sha256 constants pin the same bytes the packer used
/// (cases.json rgbaSha256 / web sha256 / alpha.py roundtrip, small 64x64 seed 0x12345678).
fn synthetic_save_rgba(width: u32, height: u32, seed: u32) -> Vec<u8> {
    let mut state = seed;
    let mut next = move || {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        state
    };
    let mut rgba = vec![0u8; width as usize * height as usize * 4];
    for y in 0..height as usize {
        for x in 0..width as usize {
            let at = (y * width as usize + x) * 4;
            rgba[at] = ((x * 255) / (width as usize - 1).max(1)) as u8;
            rgba[at + 1] = ((y * 255) / (height as usize - 1).max(1)) as u8;
            rgba[at + 2] = next() as u8;
            rgba[at + 3] = if y % 4 == 0 { if x % 3 == 0 { 0 } else { 128 } } else { 255 };
        }
    }
    rgba
}

const SMALL: (u32, u32, u32) = (64, 64, 0x1234_5678);
const SMALL_INPUT_SHA: &str = "cc05f2671275d82b19d4f703f7b3d0124cdde46c60d8dbb9c64bd57018c1fc75";
const SMALL_WEB_SHA: &str = "41eff90f2c56aaa32d4f0546701e7f87a7ccad8975bbc5e2ffb4122ddac7fe9e";
const SMALL_WEB_BYTES: usize = 9992;
const SMALL_ROUNDTRIP_SHA: &str = "a9ec286e73e00bedfaabe486364e43b5896bbd216be55a105bb12c2b8aaff6eb";

/// The ABI call the way the caller uses it: exact-size query first, then the exact-capacity encode.
fn encode_via_ffi(rgba: &[u8], width: u32, height: u32) -> Vec<u8> {
    let mut written = 0usize;
    let code = unsafe { htr_encode_png(rgba.as_ptr(), rgba.len(), width, height, null_mut(), 0, &mut written) };
    assert_eq!(code, HTR_OK, "exact-size query failed");
    let mut out = vec![0u8; written];
    let mut written_again = 0usize;
    let code = unsafe { htr_encode_png(rgba.as_ptr(), rgba.len(), width, height, out.as_mut_ptr(), out.len(), &mut written_again) };
    assert_eq!(code, HTR_OK, "encode failed");
    assert_eq!(written_again, out.len());
    out
}

fn decode_round_trip(encoded: &[u8]) -> (u32, u32, Vec<u8>) {
    let mut reader = png::Decoder::new(std::io::Cursor::new(encoded)).read_info().expect("png decode info");
    let (width, height) = (reader.info().width, reader.info().height);
    let mut pixels = vec![0u8; reader.output_buffer_size().expect("png output buffer size after read_info")];
    let frame = reader.next_frame(&mut pixels).expect("png decode frame");
    pixels.truncate(frame.buffer_size());
    (width, height, pixels)
}

/// The generated input is the same bytes the packer contracted (cases.json rgbaSha256).
#[test]
fn the_generated_input_matches_the_packed_contract() {
    assert_eq!(sha256_hex(&synthetic_save_rgba(64, 64, 0x1234_5678)), SMALL_INPUT_SHA);
}

/// The web save PNG contract on a self-contained synthetic input: the encode is byte exact.
#[test]
fn the_small_synthetic_case_reproduces_the_web_save_png() {
    let rgba = synthetic_save_rgba(SMALL.0, SMALL.1, SMALL.2);
    let encoded = encode_via_ffi(&rgba, SMALL.0, SMALL.1);
    assert_eq!(encoded.len(), SMALL_WEB_BYTES, "web save PNG byte size");
    assert_eq!(sha256_hex(&encoded), SMALL_WEB_SHA, "web save PNG sha256");
}

/// The canvas color roundtrip equals the measured alpha.py output on the same input.
#[test]
fn the_synthetic_roundtrip_matches_alpha_py() {
    let rgba = synthetic_save_rgba(SMALL.0, SMALL.1, SMALL.2);
    assert_eq!(sha256_hex(&core_png::canvas_rgba_roundtrip(&rgba)), SMALL_ROUNDTRIP_SHA);
}

#[test]
fn capacity_edges_report_the_required_size() {
    let rgba = synthetic_save_rgba(SMALL.0, SMALL.1, SMALL.2);
    let mut written = 0usize;
    let code = unsafe { htr_encode_png(rgba.as_ptr(), rgba.len(), SMALL.0, SMALL.1, null_mut(), 0, &mut written) };
    assert_eq!(code, HTR_OK, "exact-size query");
    let exact = written;
    let mut exact_buffer = vec![0u8; exact];
    let mut written_exact = 0usize;
    let code = unsafe { htr_encode_png(rgba.as_ptr(), rgba.len(), SMALL.0, SMALL.1, exact_buffer.as_mut_ptr(), exact_buffer.len(), &mut written_exact) };
    assert_eq!(code, HTR_OK, "encode with the exact capacity");
    assert_eq!(written_exact, exact);
    let mut short = vec![0xAAu8; exact - 1];
    let mut written_short = 0usize;
    let code = unsafe { htr_encode_png(rgba.as_ptr(), rgba.len(), SMALL.0, SMALL.1, short.as_mut_ptr(), short.len(), &mut written_short) };
    assert_eq!(code, HTR_ERR_SIZE, "one byte short");
    assert_eq!(written_short, exact, "the required size");
    assert!(short.iter().all(|&byte| byte == 0xAA), "out untouched on the size error");
}

/// Every argument check has its own code and leaves *written untouched.
#[test]
fn argument_checks_reject_the_boundaries() {
    let rgba = synthetic_save_rgba(SMALL.0, SMALL.1, SMALL.2);
    let mut out = vec![0u8; rgba.len()];
    let mut written = 0x55usize;
    let code = unsafe { htr_encode_png(rgba.as_ptr(), rgba.len(), SMALL.0, SMALL.1, out.as_mut_ptr(), out.len(), null_mut()) };
    assert_eq!(code, HTR_ERR_NULL, "written NULL");
    assert_eq!(written, 0x55, "written NULL did not touch the value");
    let code = unsafe { htr_encode_png(null(), rgba.len(), SMALL.0, SMALL.1, out.as_mut_ptr(), out.len(), &mut written) };
    assert_eq!(code, HTR_ERR_NULL, "rgba NULL");
    assert_eq!(written, 0x55, "written untouched on the argument errors");
    for (zero_width, zero_height) in [(0, SMALL.1), (SMALL.0, 0)] {
        let code = unsafe { htr_encode_png(rgba.as_ptr(), rgba.len(), zero_width, zero_height, out.as_mut_ptr(), out.len(), &mut written) };
        assert_eq!(code, HTR_ERR_SIZE, "zero dimension");
    }
    for length in [rgba.len() - 1, rgba.len() + 1] {
        let code = unsafe { htr_encode_png(rgba.as_ptr(), length, SMALL.0, SMALL.1, out.as_mut_ptr(), out.len(), &mut written) };
        assert_eq!(code, HTR_ERR_SIZE, "rgba_len {length}");
    }
    let code = unsafe { htr_encode_png(rgba.as_ptr(), usize::MAX, u32::MAX, u32::MAX, out.as_mut_ptr(), out.len(), &mut written) };
    assert_eq!(code, HTR_ERR_SIZE, "the length computation overflows");
    assert_eq!(written, 0x55);
    let code = unsafe { htr_encode_png(null(), rgba.len(), SMALL.0, SMALL.1, null_mut(), 0, &mut written) };
    assert_eq!(code, HTR_ERR_NULL, "rgba NULL in the query mode too");
    assert_eq!(written, 0x55);
}

/// The pixel cap rejects oversized inputs before any allocation.
#[test]
fn the_pixel_cap_rejects_oversized_inputs() {
    let rgba = vec![0u8; 4];
    let mut written = 0x55usize;
    let code = unsafe { htr_encode_png(rgba.as_ptr(), 4, 4096, 4097, null_mut(), 0, &mut written) };
    assert_eq!(code, HTR_ERR_SIZE, "over the pixel cap");
    assert_eq!(written, 0x55);
    let code = unsafe { htr_encode_png(rgba.as_ptr(), 4, 4096, 4096, null_mut(), 0, &mut written) };
    assert_eq!(code, HTR_ERR_SIZE, "at the cap the length check still rejects");
    assert_eq!(written, 0x55);
}

/// Sizes and alpha shapes the fixed case does not cover: re-encode determinism, pixel-exact round
/// trips, and one-byte sensitivity with no generated-file dependency.
#[test]
fn input_variations_round_trip_and_reencode_identically() {
    for (width, height, alpha) in [(1u32, 1u32, 255u8), (3, 5, 128), (17, 1, 255), (7, 3, 0), (64, 64, 128)] {
        let rgba: Vec<u8> = (0..width as usize * height as usize * 4)
            .map(|at| if at % 4 == 3 { alpha } else { (at * 37 % 251) as u8 })
            .collect();
        let encoded = encode_via_ffi(&rgba, width, height);
        assert_eq!(encode_via_ffi(&rgba, width, height), encoded, "{width}x{height}: deterministic");
        let (decoded_width, decoded_height, pixels) = decode_round_trip(&encoded);
        assert_eq!((decoded_width, decoded_height), (width, height), "{width}x{height}: dimensions");
        assert_eq!(pixels, core_png::canvas_rgba_roundtrip(&rgba), "{width}x{height}: pixels");
    }
}

#[test]
fn one_input_byte_changes_the_encoding() {
    let rgba = synthetic_save_rgba(SMALL.0, SMALL.1, SMALL.2);
    let mut mutated = rgba.clone();
    // the alpha byte: the first pixel is fully transparent, so only its alpha can change it
    mutated[3] ^= 1;
    assert_ne!(encode_via_ffi(&rgba, SMALL.0, SMALL.1), encode_via_ffi(&mutated, SMALL.0, SMALL.1));
}

/// The packed golden RGBA of one save case (ignored tests only: output/ is gitignored).
fn golden_rgba(id: &str) -> Vec<u8> {
    std::fs::read(format!("{REPO_ROOT}/output/retouch-golden/save/rgba/{id}.rgba8.bin"))
        .unwrap_or_else(|error| panic!("packed save RGBA {id}: {error} (run scripts/retouch-golden/packSaveV4.mjs first)"))
}

fn web_png(id: &str) -> Vec<u8> {
    std::fs::read(format!("{REPO_ROOT}/output/retouch-golden/save/web/{id}.save.png"))
        .unwrap_or_else(|error| panic!("web save PNG {id}: {error} (run scripts/retouch-golden/packSaveV4.mjs first)"))
}

/// The four save cases (saveCasesV4.mjs) with the web PNG sha256 and byte size (comparison.json).
const GOLDEN_CASES: [(&str, u32, u32, &str, usize); 4] = [
    ("save-small-64", 64, 64, "41eff90f2c56aaa32d4f0546701e7f87a7ccad8975bbc5e2ffb4122ddac7fe9e", 9992),
    ("save-mid-256x384", 256, 384, "616dd7c27b63387eea5d2bb3f2de98e836e7bb5b399e3e7cc743cd7e043b1372", 237875),
    ("save-render-384x512", 384, 512, "4d0f86fbd8d3ac04d9ceca102b40170aad8f642aea8cb84a197fc138042c5b6d", 467604),
    ("save-photo-juri-frontal", 1536, 2048, "beb01dc25553ece6c2ab8993c00f90ea260d064deb686971f587aa5d83e9964c", 6563708),
];

/// The alpha.py roundtrip sha256 of the same RGBA bins, produced 2026-11-27.
const GOLDEN_ROUNDTRIP: [(&str, &str); 4] = [
    ("save-small-64", "a9ec286e73e00bedfaabe486364e43b5896bbd216be55a105bb12c2b8aaff6eb"),
    ("save-mid-256x384", "29c21845a54e0be8a125722904a8503a38b844557082780681b8875374af2a68"),
    ("save-render-384x512", "ceb1dc240329eef1c4a60940068fc3a07d9b47e3324a897f431c87bc2b5f4bc7"),
    ("save-photo-juri-frontal", "33d216b623d07b3cd7ee790b9764541f872cbb6fd11da5b62709106b73f9bd63"),
];

/// The four real save cases (the render cases and the real photo) through the ABI with the canvas
/// roundtrip inside: 4/4 byte equality with the web save PNGs. External data only: --ignored.
#[test]
#[ignore]
fn four_web_save_cases_reproduce_byte_for_byte() {
    for (id, width, height, web_sha, web_bytes) in GOLDEN_CASES {
        let rgba = golden_rgba(id);
        assert_eq!(rgba.len(), width as usize * height as usize * 4, "{id}: rgba size");
        let web = web_png(id);
        assert_eq!(web.len(), web_bytes, "{id}: web golden byte size");
        assert_eq!(sha256_hex(&web), web_sha, "{id}: web golden sha256");
        let encoded = encode_via_ffi(&rgba, width, height);
        assert_eq!(encoded, web, "{id}: byte equality with the web save PNG");
    }
}

/// The canvas color roundtrip on the packed RGBA bins equals the measured alpha.py output
/// (external data only: --ignored).
#[test]
#[ignore]
fn the_golden_canvas_roundtrip_matches_alpha_py() {
    for (id, roundtrip_sha) in GOLDEN_ROUNDTRIP {
        let rgba = golden_rgba(id);
        assert_eq!(sha256_hex(&core_png::canvas_rgba_roundtrip(&rgba)), roundtrip_sha, "{id}: alpha.py roundtrip sha256");
    }
}

#[test]
fn rejects_misaligned_or_overlapping_destinations_before_writing() {
    let mut storage = [0usize; 8];
    let buf = storage.as_mut_ptr().cast::<u8>();
    let mut count = 11usize;
    unsafe {
        let misaligned = buf.add(1).cast::<usize>();
        assert_eq!(htr_encode_png(buf, 4, 1, 1, null_mut(), 0, misaligned), HTR_ERR_ALIGN);
        assert_eq!(htr_encode_png(buf, 4, 1, 1, null_mut(), 0, buf.cast()), HTR_ERR_SIZE);
        assert_eq!(htr_encode_png(buf, 4, 1, 1, buf, 8, &mut count), HTR_ERR_SIZE);
        assert_eq!(htr_encode_png(buf, 4, 1, 1, buf.add(8), 8, buf.add(8).cast()), HTR_ERR_SIZE);
    }
    assert_eq!(storage, [0; 8]);
    assert_eq!(count, 11);
}
