//! S1 golden fixture access: .detect.bin reading, manifest helpers, sha256, and the plane comparison
//! (byte- and channel-level) that keeps the detector input fixed and isolates the analysis port gap.

use crate::skin;
use retouch_core::json::Value;

pub const REPO_ROOT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");

/// The .detect.bin reader (scripts/retouch-golden/packDetect.mjs format, same as golden_dump.rs).
pub fn read_detect_bin(path: &str) -> DetectBin {
    let bytes = std::fs::read(path).unwrap_or_else(|e| panic!("cannot read {path}: {e}"));
    assert!(bytes.len() >= 48 && &bytes[..4] == b"HTRD", "{path}: not a .detect.bin");
    let word = |i: usize| u32::from_le_bytes(bytes[4 + i * 4..8 + i * 4].try_into().unwrap());
    assert_eq!(word(0), 1, "{path}: version");
    // Header layout: word(0) version, 1..5 original/input/kinds, 6 faces, 7 poses, 8/9 mask w/h, 10 crop_count.
    let (face_count, pose_count, mask_w, mask_h, crop_count) = (word(6) as usize, word(7) as usize, word(8), word(9), word(10) as usize);
    let mut at = 48usize;
    let mut take = |len: usize| -> &[u8] {
        let slice = &bytes[at..at + len];
        at += len;
        slice
    };
    let f64s = |raw: &[u8]| raw.chunks_exact(8).map(|c| f64::from_le_bytes(c.try_into().unwrap())).collect::<Vec<_>>();
    let mut faces = Vec::new();
    for _ in 0..face_count {
        let xy = f64s(take(478 * 2 * 8));
        faces.push((0..478).map(|i| [xy[i * 2], xy[i * 2 + 1]]).collect());
    }
    let _poses = f64s(take(pose_count * 33 * 3 * 8));
    let cells = mask_w as usize * mask_h as usize;
    let raw_mask: Vec<f32> = take(cells * 6 * 4).chunks_exact(4).map(|c| f32::from_le_bytes(c.try_into().unwrap())).collect();
    let mut crops = Vec::new();
    for _ in 0..crop_count {
        let head = take(32);
        let w = |i: usize| u32::from_le_bytes(head[i * 4..i * 4 + 4].try_into().unwrap());
        let (cw, ch) = (w(5) as usize, w(6) as usize);
        let raw_crop: Vec<f32> = take(cw * ch * 6 * 4).chunks_exact(4).map(|c| f32::from_le_bytes(c.try_into().unwrap())).collect();
        crops.push(OwnedCrop {
            face_index: w(0),
            left: f32::from_bits(w(1)),
            top: f32::from_bits(w(2)),
            width: f32::from_bits(w(3)),
            height: f32::from_bits(w(4)),
            masks_width: cw,
            masks_height: ch,
            mask: raw_crop,
        });
    }
    DetectBin {
        faces,
        ratio: word(1) as f64 / word(2) as f64,
        mask_w: mask_w as usize,
        mask_h: mask_h as usize,
        mask: raw_mask,
        crops,
    }
}

/// One parsed face crop: the rect plus its owned 6-plane mask buffer.
pub struct OwnedCrop {
    pub face_index: u32,
    pub left: f32,
    pub top: f32,
    pub width: f32,
    pub height: f32,
    pub masks_width: usize,
    pub masks_height: usize,
    pub mask: Vec<f32>,
}

impl OwnedCrop {
    fn view(&self) -> skin::sampler::CropSegmentation<'_> {
        let count = self.masks_width * self.masks_height;
        skin::sampler::CropSegmentation {
            face_index: self.face_index,
            left: self.left,
            top: self.top,
            width: self.width,
            height: self.height,
            masks_width: self.masks_width,
            masks_height: self.masks_height,
            masks: (0..6).map(|c| &self.mask[c * count..(c + 1) * count]).collect(),
        }
    }
}

/// The parsed .detect.bin: owned buffers, kept alive by the caller while its views are read.
pub struct DetectBin {
    pub faces: Vec<Vec<[f64; 2]>>,
    pub ratio: f64,
    pub mask_w: usize,
    pub mask_h: usize,
    pub mask: Vec<f32>,
    pub crops: Vec<OwnedCrop>,
}

impl DetectBin {
    pub fn segmentation(&self) -> skin::sampler::Segmentation<'_> {
        let count = self.mask_w * self.mask_h;
        skin::sampler::Segmentation {
            width: self.mask_w,
            height: self.mask_h,
            classes: (0..6).map(|c| &self.mask[c * count..(c + 1) * count]).collect(),
        }
    }

    pub fn crop_views(&self) -> Vec<skin::sampler::CropSegmentation<'_>> {
        self.crops.iter().map(|crop| crop.view()).collect()
    }
}

/// sha256 (test copy of the js_math.rs helper; common/ is a shared file this bench must not edit).
pub fn sha256_hex(data: &[u8]) -> String {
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
    let mut h: [u32; 8] = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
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

pub fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    match v.get(key) {
        Some(Value::String(s)) => s,
        other => panic!("manifest {key} not a string: {other:?}"),
    }
}

pub fn num_of(v: &Value, key: &str) -> f64 {
    match v.get(key) {
        Some(Value::Number(n)) => *n,
        other => panic!("manifest {key} not a number: {other:?}"),
    }
}

/// The skin-fixed manifest (photo ids, detection hashes, per-case scalar contract and plane hashes).
pub fn load_manifest() -> Option<Value> {
    let manifest_path = format!("{REPO_ROOT}/output/retouch-golden/skin-fixed/skin-manifest.json");
    let bytes = std::fs::read(&manifest_path).ok()?;
    Some(retouch_core::json::parse(&bytes).expect("manifest parses"))
}

pub fn manifest_photos(manifest: &Value) -> Vec<Value> {
    match manifest.get("photos") {
        Some(Value::Array(items)) => items.clone(),
        other => panic!("manifest photos: {other:?}"),
    }
}

/// Byte-level comparison of two mask planes: exact rate, largest byte gap, mean absolute gap, and
/// where the differing cells sit (row histogram over 16 bands of the 768x1024 grid).
pub fn compare_planes(label: &str, got: &[u8], want: &[u8]) {
    assert_eq!(got.len(), want.len(), "{label}: length");
    let mut exact = 0usize;
    let mut max_gap = 0u32;
    let mut sum = 0u64;
    let (width, height) = (768usize, 1024usize);
    let mut row_hits = vec![0u32; 16];
    for (i, (a, b)) in got.iter().zip(want.iter()).enumerate() {
        let gap = (*a as i32 - *b as i32).unsigned_abs();
        if gap == 0 {
            exact += 1;
        }
        max_gap = max_gap.max(gap);
        sum += gap as u64;
        if gap > 0 && i % 4 == 0 {
            row_hits[i / 4 / width * 16 / height] += 1;
        }
    }
    let rate = exact as f64 / got.len() as f64;
    println!("golden {label}: exact {rate:.6} max_gap {max_gap} mean_gap {:.4}", sum as f64 / got.len() as f64);
    let rows: Vec<String> = row_hits.iter().map(|h| format!("{h}")).collect();
    println!("golden {label}: differing cells by row band [{}]", rows.join(" "));
}

fn base_face_width(faces: &[Vec<[f64; 2]>], selected: usize) -> f64 {
    crate::skin::geometry::face_width(&faces[selected])
}

/// Runs the candidate on one recorded analysis case and compares it with the manifest: the detect.bin
/// and raw.rgba hashes pin the inputs, so any mask difference left is the analysis port itself.
/// Returns whether every plane is bit-exact.
pub fn golden_case(photo: &Value, item: &Value) -> bool {
    let id = str_of(photo, "id").to_string();
    let selected = num_of(item, "selected") as usize;
    let scope = str_of(item, "scope").to_string();
    let label = format!("{id}-{selected}-{scope}");
    let detect_path = format!("{REPO_ROOT}/output/retouch-golden/detect/{id}.detect.bin");
    let dir = format!("{REPO_ROOT}/output/retouch-golden/skin-fixed/analysis/{label}");
    let detect = read_detect_bin(&detect_path);
    let segmentation = detect.segmentation();
    let crops = detect.crop_views();
    let detect_hash = sha256_hex(&std::fs::read(&detect_path).unwrap());
    let raw_bytes = std::fs::read(format!("{dir}/raw.rgba")).unwrap();
    let (width, height) = (num_of(item, "width") as usize, num_of(item, "height") as usize);
    assert_eq!(raw_bytes.len(), width * height * 4, "{label}: raw size");
    let raw = crate::skin::spots::RgbaImage { data: &raw_bytes, width, height };

    // Input pinning: a detector difference would masquerade as an analysis port difference.
    assert_eq!(detect_hash, str_of(photo, "detectionSha256"), "{label}: detect.bin hash");
    let hashes = item.get("hashes").unwrap_or_else(|| panic!("{label}: hashes missing"));
    assert_eq!(sha256_hex(&raw_bytes), str_of(hashes, "raw"), "{label}: raw.rgba hash");

    let scope_all = scope == "all";
    let base = crate::skin::pack::build_skin_base(&detect.faces, Some(&segmentation), &crops, &raw, selected, scope_all, detect.ratio);

    // Scalar contract: face width is input geometry and must match exactly.
    assert_eq!(base_face_width(&detect.faces, selected), num_of(item, "faceWidth"), "{label}: faceWidth");
    let manifest_mean = match item.get("mean") {
        Some(Value::Array(values)) => values,
        other => panic!("{label}: mean not an array: {other:?}"),
    };
    let value_num = |v: &Value| match v {
        Value::Number(n) => *n,
        other => panic!("mean entry not a number: {other:?}"),
    };
    // mean/circleRatio are analysis results in the manifest contract: a gap fails the case.
    assert_eq!(
        base.mean,
        [value_num(&manifest_mean[0]), value_num(&manifest_mean[1]), value_num(&manifest_mean[2])],
        "{label}: mean"
    );
    assert_eq!(base.circle_ratio, num_of(item, "circleRatio"), "{label}: circleRatio");

    // The render base carries the same planes and tone without the blemish candidates: every
    // recorded case doubles as the build_skin_base_for_render regression.
    let render = crate::skin::pack::build_skin_base_for_render(&detect.faces, Some(&segmentation), &crops, &raw, selected, scope_all, detect.ratio);
    assert!(render.candidates.is_empty(), "{label}: render base computed candidates");
    assert_eq!(render.mask, base.mask, "{label}: render mask");
    assert_eq!(render.mask2, base.mask2, "{label}: render mask2");
    assert_eq!(render.mask3, base.mask3, "{label}: render mask3");
    assert_eq!(render.mean, base.mean, "{label}: render mean");
    assert_eq!(render.circle_ratio, base.circle_ratio, "{label}: render circleRatio");

    // Byte planes: hash against the recorded TS output, and when it differs, quantify by byte.
    let mut all_exact = true;
    for (name, mine) in [("mask", &base.mask), ("mask2", &base.mask2), ("mask3", &base.mask3)] {
        let want = std::fs::read(format!("{dir}/{name}.rgba")).unwrap();
        let got_hash = sha256_hex(mine);
        let want_hash = str_of(hashes, name);
        if got_hash == want_hash {
            println!("golden {label} {name}: bit-exact");
        } else {
            all_exact = false;
            println!("golden {label} {name}: differs (want {want_hash}, got {got_hash})");
            compare_planes(&format!("{label} {name}"), mine, &want);
        }
    }
    let crop_report: Vec<String> = detect.crops.iter().map(|crop| format!("face{} {}x{} at ({:.3},{:.3})", crop.face_index, crop.masks_width, crop.masks_height, crop.left, crop.top)).collect();
    println!("golden {label}: crops {} ({}), spots {}", crops.len(), crop_report.join(", "), base.candidates.len());
    all_exact
}

/// Runs one recorded case with the crop sampler dropped (empty faceSegmentations) and returns the
/// candidate's mask hash: for the mutation check that the bit-exact gate can fail for a reason.
pub fn case_mask_hash_without_crops(photo: &Value, item: &Value) -> String {
    let id = str_of(photo, "id").to_string();
    let selected = num_of(item, "selected") as usize;
    let scope_all = str_of(item, "scope") == "all";
    let detect = read_detect_bin(&format!("{REPO_ROOT}/output/retouch-golden/detect/{id}.detect.bin"));
    let segmentation = detect.segmentation();
    let dir = format!("{REPO_ROOT}/output/retouch-golden/skin-fixed/analysis/{id}-{selected}-{}", str_of(item, "scope"));
    let raw_bytes = std::fs::read(format!("{dir}/raw.rgba")).unwrap();
    let raw = crate::skin::spots::RgbaImage { data: &raw_bytes, width: num_of(item, "width") as usize, height: num_of(item, "height") as usize };
    let base = crate::skin::pack::build_skin_base(&detect.faces, Some(&segmentation), &[], &raw, selected, scope_all, detect.ratio);
    sha256_hex(&base.mask)
}
