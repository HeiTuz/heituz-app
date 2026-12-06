//! S1 standalone verification and bench for the skin-analysis CPU candidate in src/skin/.
//! Compiles the candidate directly with a path include, so lib.rs stays untouched; the main
//! integration adds "pub mod skin;" there. Fixture IO and comparison code live in support/.
//! Default suite: small deterministic regressions. Timing and golden runs: --ignored --release.
//! Run: cargo test --release --test s1_skin_bench -- --ignored --nocapture

#[path = "../src/skin/mod.rs"]
mod skin;

// Resolves the skin module's super::js and super::fdlibm while it stands outside the library.
use retouch_core::{fdlibm, js, tables};

mod support;
use support::skin_golden::{golden_case, load_manifest, manifest_photos, read_detect_bin, REPO_ROOT};
use support::synthetic::{synthetic_face, synthetic_image, synthetic_segmentation};
use skin::geometry::{blur_plane, fill_polygon, Plane};

// ---------- verification (small, deterministic) ----------

/// blur_plane must match the TypeScript blurPlane bit for bit. The expected bytes were read from the
/// TS implementation on a seeded 12x9 plane (output/s1-skin-bench/ts-bench.ts prints them).
#[test]
fn blur_matches_the_typescript_implementation() {
    let mut state = 5u32;
    let mut next = move || {
        state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        state as f64 / 4294967296.0
    };
    let mut plane = Plane::new(12, 9);
    for cell in plane.data.iter_mut() {
        *cell = next() as f32;
    }
    blur_plane(&mut plane, 2.0);
    let expected_head: [u32; 8] = [
        0x3f002132, 0x3f012cce, 0x3f014af8, 0x3f002a6c, 0x3efb4d7f, 0x3ef36b91, 0x3ee84a2d, 0x3ede0fdb,
    ];
    let expected_tail: [u32; 4] = [0x3ee79a10, 0x3ee762c7, 0x3ee8fd4e, 0x3eea2a15];
    for (i, expected) in expected_head.iter().enumerate() {
        let got = plane.data[i].to_bits();
        assert_eq!(got, *expected, "blur cell {i}: got {:08x}, want {:08x}", got, expected);
    }
    for (i, expected) in expected_tail.iter().enumerate() {
        let got = plane.data[plane.data.len() - 4 + i].to_bits();
        assert_eq!(got, *expected, "blur tail {i}: got {:08x}, want {:08x}", got, expected);
    }
}

#[test]
fn fill_polygon_fills_a_rectangle() {
    let mut plane = Plane::new(10, 10);
    fill_polygon(&mut plane, &[[2.0, 2.0], [7.0, 2.0], [7.0, 6.0], [2.0, 6.0]], 1.0);
    for y in 0..10 {
        for x in 0..10 {
            let want = (2..=6).contains(&x) && (2..=5).contains(&y);
            let got = plane.data[y * 10 + x];
            assert_eq!(got, if want { 1.0 } else { 0.0 }, "cell ({x},{y})");
        }
    }
}

#[test]
fn the_sampler_interpolates_like_the_typescript_sample_class() {
    let mut seg = synthetic_segmentation();
    // Centre of a 2x2 block of 1s at cell (128, 128): bilinear read with u=v=0.5 lands inside.
    seg.classes[3].iter_mut().for_each(|v| *v = 0.0);
    let (cx, cy) = (128usize, 128usize);
    for (x, y) in [(cx, cy), (cx + 1, cy), (cx, cy + 1), (cx + 1, cy + 1)] {
        seg.classes[3][y * seg.width + x] = 1.0;
    }
    let view = seg.view();
    let value = skin::sampler::sample_class(&view, 3, (cx as f64 + 1.0) / seg.width as f64, (cy as f64 + 1.0) / seg.height as f64);
    assert!((value - 1.0).abs() < 1e-6, "got {value}");
}

#[test]
fn the_pipeline_finds_the_seeded_spots_and_keeps_the_mean_tone() {
    let face = synthetic_face();
    let seg = synthetic_segmentation();
    let seg_view = seg.view();
    // A small deterministic grid keeps this regression fast in the default suite; the timing runs
    // use the real 1080x1440-sized grids behind the ignored bench.
    let image = synthetic_image(240, 320);
    let raw = skin::spots::RgbaImage { data: &image, width: 240, height: 320 };
    let base = skin::pack::build_skin_base(&[face.clone()], Some(&seg_view), &[], &raw, 0, false, 240.0 / 320.0);
    // The five seeded dark dots sit on the synthetic face; the detector must find some of them and
    // respect the cap.
    assert!(!base.candidates.is_empty(), "no spots found on the seeded dots");
    assert!(base.candidates.len() <= 120);
    assert!(base.mean.iter().all(|c| c.is_finite() && *c >= 0.0 && *c <= 1.0));
    assert!((0.06..=0.6).contains(&base.circle_ratio));
}

#[test]
fn crop_weight_matches_the_typescript_boundaries() {
    use skin::sampler::{crop_weight, CropSegmentation};
    let empty_plane = [0.0f32; 6];
    let crop = |left: f32, top: f32, width: f32, height: f32| CropSegmentation {
        face_index: 0, left, top, width, height, masks_width: 1, masks_height: 1, masks: vec![&empty_plane[..]],
    };
    let mid = crop(0.25, 0.25, 0.5, 0.5);
    let touching = crop(0.0, 0.0, 0.5, 1.0);
    // Pinned against cropWeight() in the TS source (ts-bench.ts prints the same cases).
    assert_eq!(crop_weight(&mid, 0.5, 0.5), 1.0);
    assert_eq!(crop_weight(&mid, 0.2, 0.5), 0.0);
    assert_eq!(crop_weight(&mid, 0.25, 0.5), 0.0); // on the crop edge itself
    assert_eq!(crop_weight(&mid, 0.3, 0.5), 1.0);
    assert_eq!(crop_weight(&mid, 0.275, 0.5), 0.5000000000000007);
    assert_eq!(crop_weight(&mid, 0.2625, 0.5), 0.15625000000000025);
    assert_eq!(crop_weight(&touching, 0.05, 0.5), 1.0); // image-touching edges do not fade
    assert_eq!(crop_weight(&touching, 0.6, 0.5), 0.0);
}

#[test]
fn the_scan_visits_only_the_typescript_step_grid() {
    // skinSpots.ts steps the candidate grid by floor(radius / 2) px (y += step, x += step): a dot
    // whose peak sits between two visited pixels must stay undetected, while the same dot on the
    // visited grid must be found. Pins the scan interval of the port.
    let (width, height) = (160usize, 160usize);
    let mut data = vec![0u8; width * height * 4];
    for cell in data.chunks_exact_mut(4) {
        cell[0] = 204;
        cell[1] = 204; // green 0.8 background
        cell[2] = 204;
        cell[3] = 255;
    }
    fn dot(data: &mut [u8], width: usize, cx: i64, cy: i64) {
        for dy in -4i64..=4 {
            for dx in -4i64..=4 {
                if dx * dx + dy * dy <= 16 {
                    let i = ((cy + dy) as usize * width + (cx + dx) as usize) * 4;
                    data[i] = 115;
                    data[i + 1] = 115; // green 0.45 disc
                    data[i + 2] = 115;
                }
            }
        }
    }
    // face_width_px = 1250 gives radius 0.004 * fw = 5 px, so step = 2 and win = 8: the peak at
    // (101, 103) is off the visited grid, the control dot at (120, 60) is on it (x - win even).
    dot(&mut data, width, 101, 103);
    dot(&mut data, width, 120, 60);
    let raw = skin::spots::RgbaImage { data: &data, width, height };
    let mut skin = Plane::new(width, height);
    skin.data.iter_mut().for_each(|v| *v = 1.0);
    let spots = skin::spots::detect_blemishes(&raw, &skin, 1250.0, 0.012);
    assert!(!spots.is_empty(), "the on-grid control dot must be found");
    for spot in &spots {
        let step = (spot.r / 2.0).floor().max(1.0) as usize;
        let win = js::js_round(spot.r * 1.5).max(1.0) as usize;
        assert_eq!((spot.x as usize - win) % step, 0, "candidate x {} not on the step-{step} grid of radius {}", spot.x, spot.r);
        assert_eq!((spot.y as usize - win) % step, 0, "candidate y {} not on the step-{step} grid of radius {}", spot.y, spot.r);
    }
}

#[test]
fn the_render_base_skips_candidates_and_matches_the_analysis_base() {
    // build_skin_base_for_render is the product's seven-key path: the same planes and tone with
    // the blemish candidates left to the analysis pass.
    let face = synthetic_face();
    let seg = synthetic_segmentation();
    let seg_view = seg.view();
    let image = synthetic_image(240, 320);
    let raw = skin::spots::RgbaImage { data: &image, width: 240, height: 320 };
    let faces = [face.clone()];
    let base = skin::pack::build_skin_base(&faces, Some(&seg_view), &[], &raw, 0, false, 240.0 / 320.0);
    let render = skin::pack::build_skin_base_for_render(&faces, Some(&seg_view), &[], &raw, 0, false, 240.0 / 320.0);
    assert!(render.candidates.is_empty(), "the render base must not compute candidates");
    assert_eq!(render.mask, base.mask, "mask planes");
    assert_eq!(render.mask2, base.mask2, "mask2 planes");
    assert_eq!(render.mask3, base.mask3, "mask3 planes");
    assert_eq!(render.mean, base.mean, "mean");
    assert_eq!(render.circle_ratio, base.circle_ratio, "circleRatio");
    assert_eq!(render.face_width, base.face_width, "face width");
    assert_eq!(render.mouth_open, base.mouth_open, "mouth open");
}

// ---------- bench (ignored; prints, asserts nothing) ----------

fn bench_one(label: &str, runs: usize, mut f: impl FnMut(usize)) {
    f(0); // warm-up
    let mut times = Vec::new();
    for run in 0..runs {
        let start = std::time::Instant::now();
        f(run);
        times.push(start.elapsed());
    }
    times.sort();
    let median = times[times.len() / 2];
    let avg: std::time::Duration = times.iter().sum::<std::time::Duration>() / times.len() as u32;
    println!("bench {label}: median {:?} avg {:?} min {:?} of {} runs", median, avg, times[0], runs);
}

#[test]
#[ignore = "S1 timing: run with --release -- --ignored --nocapture (large grids, not a regression gate)"]
fn bench_the_skin_analysis_stages() {
    let (width, height) = (1080usize, 1440usize);
    let face = vec![synthetic_face()];
    let seg = synthetic_segmentation();
    let seg_view = seg.view();
    let image = synthetic_image(width, height);
    let raw = skin::spots::RgbaImage { data: &image, width, height };
    let fw = skin::geometry::face_width(&face[0]) * width as f64;
    println!("bench input: {}x{}, fw = {:.1}px", width, height, fw);

    bench_one("blur_plane r=8", 10, |_| {
        let mut plane = Plane::new(width, height);
        blur_plane(&mut plane, 8.0);
    });
    bench_one("blur_plane r=19", 10, |_| {
        let mut plane = Plane::new(width, height);
        blur_plane(&mut plane, 19.0);
    });
    bench_one("segment_skin (sampler)", 10, |_| {
        let mut plane = Plane::new(width, height);
        skin::sampler::segment_skin(&skin::sampler::global_sampler(&seg_view), &seg_view, &mut plane, false);
    });
    bench_one("visible_features", 10, |_| {
        skin::sampler::visible_features(&skin::sampler::global_sampler(&seg_view), width, height);
    });
    bench_one("build_skin_masks scope=face", 10, |_| {
        skin::mask::build_skin_masks(&face, Some(&seg_view), &[], 0, false, width, height, 1080.0 / 1440.0, true, skin::mask::Outline::Wide);
    });
    bench_one("build_skin_masks scope=all", 10, |_| {
        skin::mask::build_skin_masks(&face, Some(&seg_view), &[], 0, true, width, height, 1080.0 / 1440.0, true, skin::mask::Outline::Wide);
    });
    bench_one("detect_blemishes", 10, |_| {
        let masks = skin::mask::build_skin_masks(&face, Some(&seg_view), &[], 0, false, width, height, 1080.0 / 1440.0, true, skin::mask::Outline::Wide);
        skin::spots::detect_blemishes(&raw, &masks.skin, masks.face_width * width as f64, 0.012);
    });
    bench_one("build_skin_base (masks+pack+tone+spots)", 10, |_| {
        skin::pack::build_skin_base(&face, Some(&seg_view), &[], &raw, 0, false, 1080.0 / 1440.0);
    });
    bench_one("build_skin_base_for_render (no spots)", 10, |_| {
        skin::pack::build_skin_base_for_render(&face, Some(&seg_view), &[], &raw, 0, false, 1080.0 / 1440.0);
    });
}

// ---------- golden (ignored; needs output/retouch-golden/skin-fixed fixtures) ----------

#[test]
#[ignore = "S1 golden: run with --release -- --ignored --nocapture (needs output/retouch-golden/skin-fixed fixtures)"]
fn golden_manifest_cases_match_the_recorded_analysis() {
    // A missing manifest fails the gate: a silent skip would report green without checking anything.
    let manifest = load_manifest().expect("skin-manifest.json missing under output/retouch-golden/skin-fixed");
    let mut bit_exact_all = true;
    for photo in manifest_photos(&manifest) {
        let items = match photo.get("analysis") {
            Some(retouch_core::json::Value::Array(items)) => items,
            other => panic!("analysis: {other:?}"),
        };
        for item in items {
            bit_exact_all &= golden_case(&photo, item);
        }
    }
    // The pass mark is bit-exact masks, not a percentage: a near miss means the port is wrong or
    // something the TS analysis reads is still missing.
    assert!(bit_exact_all, "golden masks are not bit-exact with the recorded analysis");
}

/// Mutation check: dropping the crop blended sampler (feeding the analysis the global map only, as
/// TS itself does when faceSegmentations is absent) must break the golden hashes. Guards the
/// bit-exact gate against passing for the wrong reason.
#[test]
#[ignore = "S1 golden mutation: run with --ignored alongside golden_manifest_cases"]
fn golden_masks_break_without_the_crop_sampler() {
    let manifest = load_manifest().expect("skin-manifest.json missing under output/retouch-golden/skin-fixed");
    let photo = &manifest_photos(&manifest)[0]; // juri-frontal, one face with one crop
    let item = match photo.get("analysis") {
        Some(retouch_core::json::Value::Array(items)) => &items[0],
        other => panic!("analysis: {other:?}"),
    };
    let id = support::skin_golden::str_of(photo, "id").to_string();
    let _detect = read_detect_bin(&format!("{REPO_ROOT}/output/retouch-golden/detect/{id}.detect.bin"));
    let got = support::skin_golden::case_mask_hash_without_crops(photo, item);
    let hashes = item.get("hashes").unwrap();
    let want = support::skin_golden::str_of(hashes, "mask");
    assert_ne!(got, want, "global-only sampling still matches; the crop blend is not exercised");
}
