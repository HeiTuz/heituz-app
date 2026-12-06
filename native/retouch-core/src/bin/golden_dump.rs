//! Golden runner side of the Rust core (scripts/retouch-golden/runWarp.mjs): `golden_dump [DETECT_BIN]` reads one recipe JSON
//! from stdin, runs it through the C ABI `htr_compose_warp` (with the `.detect.bin` detection when a path is given, else NULL)
//! and writes to stdout a 68-byte little-endian header followed by the map:
//!   i32 code | u32 width | u32 height (width 0 = no map) | u32 heightScale f32 bits |
//!   u32 relax_count | 4 x (u32 face index, u64 gain as f64 bits), unused slots 0
//! then width * height * 2 little-endian f32 (nothing when there is no map).
//!
//! `.detect.bin` (scripts/retouch-golden/packDetect.mjs, version 1, little endian): "HTRD", u32 version, original w/h, input
//! w/h, kinds, face_count, pose_count, mask w/h, crop_count (48 bytes), then faces 478 x (x, y) f64, poses 33 x (x, y,
//! visibility) f64, 6 planes of mask f32, then crop_count crops: u32 face_index, f32 left, top, width, height, u32 mask w/h,
//! u32 0 (32 bytes), 6 planes of mask f32 (handed to the core as `HtrFaceCrop`).
//! `golden_dump --person DETECT_BIN [FACE_INDEX]` (scripts/retouch-golden/runPerson.mjs) writes the person support grid of the face (default 0)
//! `applyFaceWarp` builds, from the library directly (`face::debug`, not the C ABI): u32 nx | u32 ny, then nx * ny little-endian f32.
//! A detection without that face or without segmentation writes nx = ny = 0 and no cells. No recipe is read.
use std::io::{Read, Write};
use std::ptr::null;

use retouch_core::compose::{MAP_HEIGHT, MAP_WIDTH};
use retouch_core::detection::{mask_len, Detection, Point, Segmentation};
use retouch_core::face::{debug::person_weights, recipe::FaceRecipe};
use retouch_core::ffi::{htr_compose_warp, HtrDetection, HtrFaceCrop, HtrWarpInfo, FACE_POINTS, MAX_RELAX, POSE_POINTS};

const HEADER_BYTES: usize = 48;
const CROP_HEADER_BYTES: usize = 32;

struct Crop {
    face_index: u32,
    rect: [f32; 4],
    mask_w: u32,
    mask_h: u32,
    mask: Vec<f32>,
}

struct DetectBin {
    header: [u32; 11],
    faces: Vec<f64>,
    poses: Vec<f64>,
    mask: Vec<f32>,
    crops: Vec<Crop>,
}

fn f32s(raw: &[u8]) -> Vec<f32> {
    raw.chunks_exact(4).map(|c| f32::from_le_bytes(c.try_into().unwrap())).collect()
}

fn read_detect_bin(bytes: &[u8]) -> Result<DetectBin, String> {
    if bytes.len() < HEADER_BYTES || &bytes[..4] != b"HTRD" {
        return Err("not a .detect.bin".into());
    }
    let mut header = [0u32; 11];
    for (i, slot) in header.iter_mut().enumerate() {
        *slot = u32::from_le_bytes(bytes[4 + i * 4..8 + i * 4].try_into().unwrap());
    }
    if header[0] != 1 {
        return Err(format!(".detect.bin version {}", header[0]));
    }
    let [_, _, _, _, _, _, face_count, pose_count, mask_w, mask_h, crop_count] = header.map(|v| v as usize);
    let mut at: usize = HEADER_BYTES;
    let mut take = |len: Option<usize>| -> Result<&[u8], String> {
        let end = len.and_then(|len| at.checked_add(len)).ok_or(".detect.bin sizes overflow")?;
        let slice = bytes.get(at..end).ok_or(".detect.bin is truncated")?;
        at = end;
        Ok(slice)
    };
    let f64s = |raw: &[u8]| raw.chunks_exact(8).map(|c| f64::from_le_bytes(c.try_into().unwrap())).collect::<Vec<_>>();
    let faces = f64s(take(face_count.checked_mul(FACE_POINTS as usize * 2 * 8))?);
    let poses = f64s(take(pose_count.checked_mul(POSE_POINTS as usize * 3 * 8))?);
    let mask = f32s(take(mask_len(mask_w, mask_h).and_then(|cells| cells.checked_mul(4)))?);
    let mut crops = Vec::new();
    for _ in 0..crop_count {
        let head = take(Some(CROP_HEADER_BYTES))?;
        let word = |i: usize| u32::from_le_bytes(head[i * 4..i * 4 + 4].try_into().unwrap());
        let rect = [1, 2, 3, 4].map(|i| f32::from_bits(word(i)));
        if word(7) != 0 {
            return Err(".detect.bin crop reserved word must be zero".into());
        }
        let (w, h) = (word(5), word(6));
        let plane = take(mask_len(w as usize, h as usize).and_then(|cells| cells.checked_mul(4)))?;
        crops.push(Crop { face_index: word(0), rect, mask_w: w, mask_h: h, mask: f32s(plane) });
    }
    if at != bytes.len() {
        return Err(format!(".detect.bin has {} bytes after the last crop", bytes.len() - at));
    }
    Ok(DetectBin { header, faces, poses, mask, crops })
}

fn ptr<T>(empty: bool, p: *const T) -> *const T {
    if empty { null() } else { p }
}

/// The header of the output: code, the map's size and scale, then the fold-relaxation entries.
fn header_bytes(code: i32, info: &HtrWarpInfo) -> Vec<u8> {
    let mut out = Vec::with_capacity(16 + 4 + MAX_RELAX * 12);
    out.extend_from_slice(&code.to_le_bytes());
    let (width, height, scale) = if code == 0 && info.has_map == 1 { (info.width, info.height, info.height_scale.to_bits()) } else { (0, 0, 0) };
    for value in [width, height, scale] {
        out.extend_from_slice(&value.to_le_bytes());
    }
    let count = if width == 0 { 0 } else { info.relax_count };
    out.extend_from_slice(&count.to_le_bytes());
    for slot in 0..MAX_RELAX {
        let (face, gain) = if (slot as u32) < count { (info.relax_face[slot], info.relax_gain[slot]) } else { (0, 0.0) };
        out.extend_from_slice(&face.to_le_bytes());
        out.extend_from_slice(&gain.to_bits().to_le_bytes());
    }
    out
}

/// The detection of a `.detect.bin` as the core reads it (the crops are not needed for the person grid).
fn detection_of(bin: &DetectBin) -> Detection<'_> {
    let [_, original_w, original_h, _, _, kinds, _, _, mask_w, mask_h, _] = bin.header;
    let faces = bin.faces.chunks_exact(FACE_POINTS as usize * 2).map(|face| face.chunks_exact(2).map(|p| [p[0], p[1]]).collect()).collect();
    let poses = bin.poses.chunks_exact(POSE_POINTS as usize * 3).map(|pose| {
        pose.chunks_exact(3).map(|p| Point { x: p[0], y: p[1], visibility: if p[2].is_nan() { None } else { Some(p[2]) } }).collect()
    }).collect();
    let segmentation = if kinds & 4 != 0 { Segmentation::new(mask_w as usize, mask_h as usize, &bin.mask) } else { None };
    Detection { original_w, original_h, faces, poses, segmentation, face_crops: Vec::new() }
}

fn run_person(args: &[String]) -> std::io::Result<()> {
    let path = args.first().ok_or_else(|| std::io::Error::other("--person needs a .detect.bin path"))?;
    let selected = args.get(1).map_or(Ok(0), |text| text.parse::<u32>()).map_err(std::io::Error::other)?;
    let bin = read_detect_bin(&std::fs::read(path)?).map_err(|e| std::io::Error::other(format!("{path}: {e}")))?;
    let grid = person_weights(&FaceRecipe::blank(selected), &detection_of(&bin));
    let (nx, ny, cells) = grid.map_or((0, 0, Vec::new()), |(nx, ny, cells)| (nx as u32, ny as u32, cells));
    let mut out = Vec::with_capacity(8 + cells.len() * 4);
    out.extend_from_slice(&nx.to_le_bytes());
    out.extend_from_slice(&ny.to_le_bytes());
    cells.iter().for_each(|value| out.extend_from_slice(&value.to_le_bytes()));
    std::io::stdout().lock().write_all(&out)
}

fn main() -> std::io::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().is_some_and(|arg| arg == "--person") {
        return run_person(&args[1..]);
    }
    let mut input = Vec::new();
    std::io::stdin().read_to_end(&mut input)?;
    let bin = match args.first() {
        None => None,
        Some(path) => Some(read_detect_bin(&std::fs::read(path)?).map_err(|e| std::io::Error::other(format!("{path}: {e}")))?),
    };
    let crops: Vec<HtrFaceCrop> = bin.iter().flat_map(|b| &b.crops).map(|c| HtrFaceCrop {
        face_index: c.face_index, left: c.rect[0], top: c.rect[1], width: c.rect[2], height: c.rect[3],
        mask_w: c.mask_w, mask_h: c.mask_h, reserved: 0, mask: ptr(c.mask.is_empty(), c.mask.as_ptr()),
    }).collect();
    let det = bin.as_ref().map(|b| {
        let [_, original_w, original_h, input_w, input_h, kinds, face_count, pose_count, mask_w, mask_h, crop_count] = b.header;
        HtrDetection {
            original_w, original_h, input_w, input_h, kinds, face_count, face_points: FACE_POINTS, pose_count, pose_points: POSE_POINTS,
            mask_w, mask_h, crop_count,
            faces: ptr(b.faces.is_empty(), b.faces.as_ptr()),
            poses: ptr(b.poses.is_empty(), b.poses.as_ptr()),
            mask: ptr(b.mask.is_empty(), b.mask.as_ptr()),
            crops: ptr(crops.is_empty(), crops.as_ptr()),
        }
    });
    let mut map = vec![0f32; MAP_WIDTH * MAP_HEIGHT * 2];
    let mut info = HtrWarpInfo::default();
    let det_ptr = det.as_ref().map_or(null(), |d| d as *const HtrDetection);
    // SAFETY: every pointer is either NULL or a live Vec of the length the header states.
    let code = unsafe { htr_compose_warp(det_ptr, input.as_ptr(), input.len(), map.as_mut_ptr(), map.len(), &mut info) };
    let has_map = code == 0 && info.has_map == 1;
    let mut out = header_bytes(code, &info);
    if has_map {
        out.reserve(map.len() * 4);
        for value in &map {
            out.extend_from_slice(&value.to_le_bytes());
        }
    }
    std::io::stdout().lock().write_all(&out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_extra_bytes_after_a_crop_and_nonzero_reserved_words() {
        let mut bytes = b"HTRD".to_vec();
        for word in [1u32, 1, 1, 1, 1, 5, 1, 0, 1, 1, 1] {
            bytes.extend_from_slice(&word.to_le_bytes());
        }
        bytes.resize(bytes.len() + FACE_POINTS as usize * 16 + 24, 0);
        let crop = bytes.len();
        for word in [0u32, 0, 0, 1f32.to_bits(), 1f32.to_bits(), 1, 1, 0] {
            bytes.extend_from_slice(&word.to_le_bytes());
        }
        bytes.resize(bytes.len() + 24, 0);
        assert!(read_detect_bin(&bytes).is_ok());
        bytes.push(0);
        assert!(read_detect_bin(&bytes).err().unwrap().contains("after the last crop"));
        bytes.pop();
        bytes[crop + 28] = 1;
        assert!(read_detect_bin(&bytes).err().unwrap().contains("reserved"));
    }

    /// runWarp.mjs reads this layout: 16 bytes, relax_count, then 4 slots of (u32 face, f64 gain bits); an error or no map has no relax entries.
    #[test]
    fn the_header_carries_the_relaxation_gains_as_f64_bits() {
        let mut gain = 1.0f64;
        for _ in 0..13 {
            gain -= 0.05;
        }
        let mut info = HtrWarpInfo { has_map: 1, width: 256, height: 512, height_scale: 1.5, relax_count: 2, ..HtrWarpInfo::default() };
        info.relax_face = [0, 3, 0, 0];
        info.relax_gain = [gain, 0.0, 0.0, 0.0];
        let out = header_bytes(0, &info);
        assert_eq!(out.len(), 68);
        let word = |at: usize| u32::from_le_bytes(out[at..at + 4].try_into().unwrap());
        assert_eq!([word(4), word(8), word(12), word(16)], [256, 512, 1.5f32.to_bits(), 2]);
        assert_eq!((word(20), u64::from_le_bytes(out[24..32].try_into().unwrap())), (0, gain.to_bits()));
        assert_eq!(word(32), 3);
        assert_eq!(word(44), 0);
        assert_eq!(header_bytes(-4, &info)[4..], header_bytes(0, &HtrWarpInfo::default())[4..]);
    }
}
