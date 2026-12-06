//! Port of ui/src/lib/retouch/skinMask.ts: the twelve weight planes of the skin analysis.
//! Landmark ring indices come from the generated MEDIAPIPE_478 table (the TypeScript face/topology.ts
//! source of truth); only the fields the analysis reads are unpacked.

use crate::skin::geometry::{blur_plane, face_width, fill_disc, fill_polygon, grow, mouth_open, ring, Plane, Pt};
use crate::skin::sampler::{blended_sampler, hair_free_plane, sample_class, segment_skin, visible_features, ClassSampler, CropSegmentation, Segmentation};
use crate::skin::regions::build_regions;
use crate::skin::smooth;

/// All lengths below are fractions of the selected face's width.
const FOREHEAD_REACH: f64 = 0.2;
const OUTLINE_FEATHER: f64 = 0.05;
const OUTLINE_GROW: f64 = 1.05;
const NECK_LINK: f64 = 0.5;
const NECK_DROP: f64 = 0.3;
const NECK_FEATHER: f64 = 0.12;
const NECK_HALF_WIDTH: f64 = 0.3;
const NECK_COLUMN_FEATHER: f64 = 0.15;

/// The ring indices the analysis reads, unpacked from the generated table (skinGeometry.ts ringsOf).
pub struct Rings {
    pub face_oval: Vec<usize>,
    pub eyes: [Vec<usize>; 2],
    pub brows: [Vec<usize>; 2],
    pub lips_outer: Vec<usize>,
    pub lips_inner: Vec<usize>,
    pub nostrils: Vec<usize>,
}

/// The topology fields the analysis reads (face/topology.ts MEDIAPIPE_478).
pub struct Topology {
    pub width_ends: [usize; 2],
    pub eye_lower_row: [Vec<usize>; 2],
    pub eye_outer: [usize; 2],
    pub eye_inner: [usize; 2],
    pub nose_base: usize,
    pub nostrils: [usize; 2],
    pub mouth_corner: [usize; 2],
    pub upper_lip_inner: usize,
    pub lower_lip_inner: usize,
    pub iris: [usize; 2],
    pub iris_ring: [Vec<usize>; 2],
    pub forehead_top_edge: Vec<usize>,
    pub brow_upper_row: Vec<usize>,
    pub brow_inner_upper: [usize; 2],
    pub rings: Rings,
}

use super::tables::generated::Value;

fn index_list(value: &Value) -> Vec<usize> {
    value.items().iter().map(|entry| entry.num() as usize).collect()
}

fn index_pair(value: &Value) -> [usize; 2] {
    let items = value.items();
    [items[0].num() as usize, items[1].num() as usize]
}

/// The one numbering there is (face/topology.ts topologyForPoints always returns MEDIAPIPE_478).
pub fn topology() -> &'static Topology {
    static TOPOLOGY: std::sync::OnceLock<Topology> = std::sync::OnceLock::new();
    TOPOLOGY.get_or_init(|| {
        let table = &super::tables::generated::MEDIAPIPE_478;
        Topology {
            width_ends: index_pair(table.get("widthEnds").unwrap()),
            eye_lower_row: [index_list(&table.get("eyeLowerRow").unwrap().items()[0]), index_list(&table.get("eyeLowerRow").unwrap().items()[1])],
            eye_outer: index_pair(table.get("eyeOuter").unwrap()),
            eye_inner: index_pair(table.get("eyeInner").unwrap()),
            nose_base: table.get("noseBase").unwrap().num() as usize,
            nostrils: index_pair(table.get("nostrils").unwrap()),
            mouth_corner: index_pair(table.get("mouthCorner").unwrap()),
            upper_lip_inner: table.get("upperLipInner").unwrap().num() as usize,
            lower_lip_inner: table.get("lowerLipInner").unwrap().num() as usize,
            iris: index_pair(table.get("iris").unwrap()),
            iris_ring: [index_list(&table.get("irisRing").unwrap().items()[0]), index_list(&table.get("irisRing").unwrap().items()[1])],
            forehead_top_edge: index_list(table.get("foreheadTopEdge").unwrap()),
            brow_upper_row: index_list(table.get("browUpperRow").unwrap()),
            brow_inner_upper: index_pair(table.get("browInnerUpper").unwrap()),
            rings: Rings {
                face_oval: index_list(table.get("faceOval").unwrap()),
                eyes: [index_list(&table.get("eyeRing").unwrap().items()[0]), index_list(&table.get("eyeRing").unwrap().items()[1])],
                brows: [index_list(&table.get("browRing").unwrap().items()[0]), index_list(&table.get("browRing").unwrap().items()[1])],
                lips_outer: index_list(table.get("lipsOuter").unwrap()),
                lips_inner: index_list(table.get("lipsInner").unwrap()),
                nostrils: index_list(table.get("nostrils").unwrap()),
            },
        }
    })
}

/// face/topology.ts widthEnds (skinGeometry.ts faceWidth reads it).
pub fn topology_width_ends() -> [usize; 2] {
    topology().width_ends
}

/// skinMask.ts SkinMasks: the analysis output planes.
pub struct SkinMasks {
    pub skin: Plane,
    pub eye: Plane,
    pub circles: Plane,
    pub teeth: Plane,
    pub face_width: f64,
    pub mouth_open: bool,
    pub forehead: Plane,
    pub glabella: Plane,
    pub crow: Plane,
    pub smile: Plane,
    pub marionette: Plane,
    pub lips: Plane,
    pub iris: Plane,
    pub whites: Plane,
}

/// skinMask.ts SkinMaskOptions.
#[derive(Clone, Copy)]
pub enum Outline {
    Wide,
    Legacy,
}

/// The face frame in pixels: centre, the direction up the face and how far the outline reaches along it each way.
fn outline_frame(face: &[[f64; 2]], points: &[Pt], width: usize, height: usize) -> (Pt, Pt, Vec<f64>, f64, f64, f64) {
    let topo = topology();
    let a = [face[topo.width_ends[0]][0] * width as f64, face[topo.width_ends[0]][1] * height as f64];
    let b = [face[topo.width_ends[1]][0] * width as f64, face[topo.width_ends[1]][1] * height as f64];
    let length = super::js::js_hypot(b[0] - a[0], b[1] - a[1]);
    let length = if length == 0.0 { 1.0 } else { length };
    let up = [(b[1] - a[1]) / length, -(b[0] - a[0]) / length];
    let n = points.len() as f64;
    let centre = [points.iter().map(|p| p[0]).sum::<f64>() / n, points.iter().map(|p| p[1]).sum::<f64>() / n];
    let along: Vec<f64> = points.iter().map(|p| (p[0] - centre[0]) * up[0] + (p[1] - centre[1]) * up[1]).collect();
    let top = along.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    let bottom = along.iter().cloned().fold(f64::INFINITY, f64::min);
    let (top, bottom) = (if top == 0.0 { 1.0 } else { top }, if bottom == 0.0 { -1.0 } else { bottom });
    (up, centre, along, top, bottom, length)
}

/// Moves the upper part of the outline up the face, more the higher the point is.
fn lift_forehead(face: &[[f64; 2]], outline: &[Pt], width: usize, height: usize) -> Vec<Pt> {
    let (up, _, along, top, _, length) = outline_frame(face, outline, width, height);
    outline
        .iter()
        .zip(along.iter())
        .map(|(p, &a)| {
            let lift = (a / top).max(0.0) * FOREHEAD_REACH * length;
            [p[0] + up[0] * lift, p[1] + up[1] * lift]
        })
        .collect()
}

/// The face outline as a weight plane: the landmark oval grown sideways by sideways, optionally lifted
/// to the hairline, blurred by blur pixels.
fn outline_weight(face: &[[f64; 2]], sideways: f64, lift: bool, blur: f64, width: usize, height: usize) -> Plane {
    let topo = topology();
    let mut plane = Plane::new(width, height);
    let oval = grow(&ring(face, &topo.rings.face_oval, width, height), sideways, 1.0);
    let shape = if lift { lift_forehead(face, &oval, width, height) } else { oval };
    fill_polygon(&mut plane, &shape, 1.0);
    blur_plane(&mut plane, blur);
    for cell in plane.data.iter_mut() {
        *cell = (*cell as f64 * 1.5).min(1.0) as f32;
    }
    plane
}

/// 1 outside every other face's landmark oval, falling to 0 inside, so the wider outline of the selected
/// face never reaches a neighbour's cheek.
fn away_from_other_faces(faces: &[Vec<[f64; 2]>], selected: usize, feather: f64, width: usize, height: usize) -> Option<Plane> {
    let topo = topology();
    let mut plane = Plane::new(width, height);
    let mut any = false;
    for (i, other) in faces.iter().enumerate() {
        if i == selected {
            continue;
        }
        any = true;
        let oval = grow(&ring(other, &topo.rings.face_oval, width, height), 1.02, 1.0);
        fill_polygon(&mut plane, &oval, 1.0);
    }
    if !any {
        return None;
    }
    blur_plane(&mut plane, feather);
    for cell in plane.data.iter_mut() {
        *cell = (1.0 - (*cell as f64 * 1.5).min(1.0)) as f32;
    }
    Some(plane)
}

/// Multiplies the skin plane by the face outline (scope face); returns the hair-free plane the neck link reuses.
#[allow(clippy::too_many_arguments)]
fn apply_outline(
    skin: &mut Plane,
    face: &[[f64; 2]],
    faces: &[Vec<[f64; 2]>],
    selected: usize,
    sample: &ClassSampler,
    outline: Outline,
    fw: f64,
    feather: f64,
    width: usize,
    height: usize,
) -> Plane {
    let legacy = outline_weight(face, 1.02, false, feather, width, height);
    let hair_free = hair_free_plane(sample, width, height);
    let wide = match outline {
        Outline::Legacy => None,
        Outline::Wide => Some(outline_weight(face, OUTLINE_GROW, true, (fw * OUTLINE_FEATHER).max(1.0), width, height)),
    };
    let apart = wide.as_ref().and_then(|_| away_from_other_faces(faces, selected, feather, width, height));
    for i in 0..skin.data.len() {
        let extra = match (&wide, &apart) {
            (Some(wide), Some(apart)) => wide.data[i] as f64 * hair_free.data[i] as f64 * apart.data[i] as f64,
            (Some(wide), None) => wide.data[i] as f64 * hair_free.data[i] as f64,
            (None, _) => 0.0,
        };
        let blend = (legacy.data[i] as f64).max(extra);
        skin.data[i] = (skin.data[i] as f64 * blend) as f32;
    }
    hair_free
}

/// skinMask.ts cheekBand: the two bands under the eyes, in face-width-relative offsets.
fn cheek_band(face: &[[f64; 2]], width: usize, height: usize) -> Vec<Vec<Pt>> {
    let topo = topology();
    let mut bands = Vec::new();
    for s in 0..2 {
        // TS destructure: for (const [outer, inner, lower] of [eyeInner, eyeOuter, eyeLowerRow]) —
        // the names swap the rings; the band starts at the inner corner and ends at the outer one.
        let a = face[topo.eye_inner[s]];
        let b = face[topo.eye_outer[s]];
        let w = super::js::js_hypot((a[0] - b[0]) * width as f64, (a[1] - b[1]) * height as f64);
        let drop_top = 0.12 * w;
        let drop_bottom = 0.75 * w;
        // pts carry raw pixel coordinates, like the TypeScript band; drops apply per arc below and
        // the f64 operation order must match (top arc y + dropTop, reversed arc y + dropBottom).
        let mut pts: Vec<Pt> = Vec::new();
        pts.push([a[0] * width as f64, a[1] * height as f64]);
        for &i in topo.eye_lower_row[s].iter() {
            pts.push([face[i][0] * width as f64, face[i][1] * height as f64]);
        }
        pts.push([b[0] * width as f64, b[1] * height as f64]);
        let top_arc: Vec<Pt> = pts.iter().map(|p| [p[0], p[1] + drop_top]).collect();
        let bottom_arc: Vec<Pt> = pts.iter().rev().map(|p| [p[0], p[1] + drop_bottom]).collect();
        bands.push([&top_arc[..], &bottom_arc[..]].concat());
    }
    bands
}

/// skinMask.ts protect: removes eyes, brows, lips and nostril discs from a plane, feathered.
fn protect(plane: &mut Plane, face: &[[f64; 2]], feather: f64) {
    let topo = topology();
    let (width, height) = (plane.width, plane.height);
    let mut hole = Plane::new(width, height);
    for eye in [&topo.rings.eyes[1], &topo.rings.eyes[0]] {
        let grown = grow(&ring(face, eye, width, height), 1.3, 1.9);
        fill_polygon(&mut hole, &grown, 1.0);
    }
    for brow in [&topo.rings.brows[1], &topo.rings.brows[0]] {
        let grown = grow(&ring(face, brow, width, height), 1.08, 1.5);
        fill_polygon(&mut hole, &grown, 1.0);
    }
    let lips = grow(&ring(face, &topo.rings.lips_outer, width, height), 1.12, 1.25);
    fill_polygon(&mut hole, &lips, 1.0);
    let fw = face_width(face) * width as f64;
    for index in topo.rings.nostrils.iter() {
        fill_disc(&mut hole, [face[*index][0] * width as f64, face[*index][1] * height as f64], fw * 0.045, 1.0);
    }
    blur_plane(&mut hole, feather);
    for i in 0..plane.data.len() {
        plane.data[i] = (plane.data[i] as f64 * (1.0 - smooth(hole.data[i] as f64 / 0.6))) as f32;
    }
}

/// skinMask.ts neckBand: the band under the jaw, blurred, kept out of the face oval and inside the neck column.
fn neck_band(face: &[[f64; 2]], fw: f64, width: usize, height: usize) -> Option<Plane> {
    let topo = topology();
    let outline = ring(face, &topo.rings.face_oval, width, height);
    let (up, centre, along, _top, bottom, _length) = outline_frame(face, &outline, width, height);
    let jaw: Vec<Pt> = outline.iter().zip(along.iter()).filter(|(_, &a)| a < bottom * 0.4).map(|(p, _)| *p).collect();
    if jaw.len() < 3 {
        return None;
    }
    let drop = fw * NECK_DROP;
    let mut band = Plane::new(width, height);
    let mut polygon: Vec<Pt> = jaw.clone();
    for p in jaw.iter().rev() {
        polygon.push([p[0] - up[0] * drop, p[1] - up[1] * drop]);
    }
    fill_polygon(&mut band, &polygon, 1.0);
    blur_plane(&mut band, (fw * NECK_FEATHER).max(1.0));
    let inside = outline_weight(face, 1.0, false, (fw * 0.02).max(1.0), width, height);
    let right = [-up[1], up[0]];
    for y in 0..height {
        for x in 0..width {
            let i = y * width + x;
            let side = ((x as f64 + 0.5 - centre[0]) * right[0] + (y as f64 + 0.5 - centre[1]) * right[1]).abs();
            let column = 1.0 - smooth((side - NECK_HALF_WIDTH * fw) / (NECK_COLUMN_FEATHER * fw));
            band.data[i] = ((band.data[i] as f64 * 1.5).min(1.0) * (1.0 - inside.data[i] as f64) * column) as f32;
        }
    }
    Some(band)
}

/// Continues the skin weight onto the neck below the jaw, bodySkin only, never above NECK_LINK.
fn link_neck(skin: &mut Plane, face: &[[f64; 2]], hair_free: &Plane, mask: &Segmentation, fw: f64) {
    let (width, height) = (skin.width, skin.height);
    let band = match neck_band(face, fw, width, height) {
        Some(band) => band,
        None => return,
    };
    for y in 0..height {
        for x in 0..width {
            let i = y * width + x;
            if band.data[i] <= 0.001 {
                continue;
            }
            let u = (x as f64 + 0.5) / width as f64;
            let v = (y as f64 + 0.5) / height as f64;
            let body = smooth((sample_class(mask, crate::skin::BODY_SKIN, u, v) - 0.3) / 0.4) * hair_free.data[i] as f64;
            skin.data[i] = (skin.data[i] as f64).max(NECK_LINK * band.data[i] as f64 * body) as f32;
        }
    }
}

/// skinMask.ts buildSkinMasks: the twelve weight planes on a width x height grid. original_ratio is
/// detection.original.width / height; options_neck is the options.neck default-true flag.
#[allow(clippy::too_many_arguments)]
pub fn build_skin_masks<'a>(
    faces: &[Vec<[f64; 2]>],
    segmentation: Option<&'a Segmentation<'a>>,
    face_crops: &'a [CropSegmentation<'a>],
    selected: usize,
    scope_all: bool,
    width: usize,
    height: usize,
    original_ratio: f64,
    options_neck: bool,
    outline: Outline,
) -> SkinMasks {
    let mut out = SkinMasks {
        skin: Plane::new(width, height),
        eye: Plane::new(width, height),
        circles: Plane::new(width, height),
        teeth: Plane::new(width, height),
        face_width: 0.0,
        mouth_open: false,
        forehead: Plane::new(width, height),
        glabella: Plane::new(width, height),
        crow: Plane::new(width, height),
        smile: Plane::new(width, height),
        marionette: Plane::new(width, height),
        lips: Plane::new(width, height),
        iris: Plane::new(width, height),
        whites: Plane::new(width, height),
    };
    let face = match (segmentation, faces.get(selected)) {
        (Some(_), Some(face)) => face,
        _ => return out,
    };
    let segmentation = segmentation.unwrap();
    out.face_width = face_width(face);
    let fw = out.face_width * width as f64;
    let feather = (fw * 0.025).max(1.0);
    let sample = blended_sampler(segmentation, face_crops, selected);
    let mut hair_free = Plane::new(width, height);
    segment_skin(&sample, segmentation, &mut out.skin, scope_all);
    blur_plane(&mut out.skin, (fw * 0.02).max(1.0));
    if !scope_all {
        hair_free = apply_outline(&mut out.skin, face, faces, selected, &sample, outline, fw, feather, width, height);
    }
    let open = out.skin.clone();
    if scope_all {
        for other in faces.iter() {
            protect(&mut out.skin, other, feather);
        }
    } else {
        protect(&mut out.skin, face, feather);
    }
    if !scope_all && options_neck {
        link_neck(&mut out.skin, face, &hair_free, segmentation, fw);
    }
    let topo = topology();
    for eye in [&topo.rings.eyes[1], &topo.rings.eyes[0]] {
        let grown = grow(&ring(face, eye, width, height), 0.98, 0.9);
        fill_polygon(&mut out.eye, &grown, 1.0);
    }
    blur_plane(&mut out.eye, (fw * 0.004).max(1.0));
    for band in cheek_band(face, width, height) {
        fill_polygon(&mut out.circles, &band, 1.0);
    }
    blur_plane(&mut out.circles, feather * 1.5);
    for i in 0..out.circles.data.len() {
        out.circles.data[i] *= ((out.skin.data[i] as f64 * 2.0).min(1.0)) as f32;
    }
    out.mouth_open = mouth_open(face, original_ratio);
    let visible = visible_features(&sample, width, height);
    let regions = build_regions(face, &open, &visible, width, height);
    out.forehead = regions.forehead;
    out.glabella = regions.glabella;
    out.crow = regions.crow;
    out.smile = regions.smile;
    out.marionette = regions.marionette;
    out.lips = regions.lips;
    out.iris = regions.iris;
    out.whites = regions.whites;
    if out.mouth_open {
        let grown = grow(&ring(face, &topo.rings.lips_inner, width, height), 0.92, 0.85);
        fill_polygon(&mut out.teeth, &grown, 1.0);
        blur_plane(&mut out.teeth, (fw * 0.003).max(1.0));
    }
    for feature in [&mut out.eye, &mut out.iris, &mut out.whites, &mut out.teeth] {
        for i in 0..feature.data.len() {
            feature.data[i] *= visible.data[i];
        }
    }
    out
}
