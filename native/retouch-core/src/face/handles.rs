//! The handle registry and the face, contour, zoom and skin passes.

use crate::detection::Segmentation;
use crate::face::FaceFrame;
use crate::face::builders::{builder, full_eye_size, width_contour, Builder, KeyInput};
use crate::face::context::FaceContext;
use crate::face::handle::{compose_handles, FeatureRegion, Handle, MaskKind};
use crate::face::locality::{localize_feature, protect_facial_features};
use crate::face::recipe::{key_index, FaceRecipe, PairedGeometry, Side};
use crate::face::route::{route, uses_contour_rule, uses_feature_blobs, Stage};
use crate::face::weights::{build_handle_weights, sample_weight};
use crate::js::{js_max, js_min};
use crate::recipe::FACE_KEYS;
use crate::tables::generated::REFERENCE_FEATURE_GAINS;

pub const PORTED_GROUPS: &[&str] = &["mouth", "brows", "eyes", "nose", "symmetry", "shape", "portrait"];
pub const PORTED: bool = !PORTED_GROUPS.is_empty();

#[derive(Clone, Copy, PartialEq, Eq)]
struct Control {
    key: usize,
    side: Option<Side>,
    ordinal: usize,
}

struct BuiltHandle<'a> {
    control: Control,
    handle: Handle<'a>,
}

fn feature_input(face: &FaceRecipe, key: &str, raw: f64) -> f64 {
    if face.feature_version.unwrap_or(0.0) >= 1.0 {
        if let Some(gains) = REFERENCE_FEATURE_GAINS.get(key) {
            return raw * gains.get(if raw < 0.0 { "negative" } else { "positive" }).unwrap().num();
        }
    }
    raw
}

fn append<'a>(out: &mut Vec<BuiltHandle<'a>>, handles: Vec<Handle<'a>>, key: usize, side: Option<Side>, people: &[FeatureRegion]) {
    for (ordinal, mut handle) in handles.into_iter().enumerate() {
        if handle.moves() {
            handle.protected_regions.extend_from_slice(people);
            out.push(BuiltHandle { control: Control { key, side, ordinal }, handle });
        }
    }
}

fn build_width<'a>(out: &mut Vec<BuiltHandle<'a>>, face: &FaceRecipe, index: usize, ctx: &FaceContext<'a>, make: Builder, people: &[FeatureRegion]) {
    for side in [Side::Right, Side::Left] {
        let version = face.geometry_version(PairedGeometry::FaceWidth, side);
        let value = feature_input(face, "faceWidth", face.value(index, side) / 100.0);
        let value = if version == 3.0 { value * value.abs() } else { value };
        let input = match side {
            Side::Left => KeyInput { left: value, right: 0.0 },
            Side::Right => KeyInput { left: 0.0, right: value },
        };
        let mut handles = if version == 4.0 { width_contour::build(ctx, input) } else { make(ctx, input) };
        if version >= 2.0 {
            protect_facial_features(&mut handles, ctx);
        }
        append(out, handles, index, Some(side), if version == 4.0 { people } else { &[] });
    }
}

fn build_eye_size<'a>(handles: &mut Vec<BuiltHandle<'a>>, face: &FaceRecipe, index: usize, ctx: &FaceContext<'a>, make: Builder, input: KeyInput) {
    // registry.ts pairedGeometryHandles: eye size builds each side on its own geometry version, the revised
    // version 2 as the whole-eye handle whose region becomes the flat core.
    for side in [Side::Right, Side::Left] {
        let value = if side == Side::Left { input.left } else { input.right };
        if value == 0.0 {
            continue;
        }
        let side_input = KeyInput { left: if side == Side::Left { value } else { 0.0 }, right: if side == Side::Right { value } else { 0.0 } };
        let revised = face.geometry_version(PairedGeometry::EyeSize, side) >= 2.0;
        let mut built = if revised { full_eye_size(ctx, side_input) } else { make(ctx, side_input) };
        localize_feature("eyeSize", &mut built, ctx);
        if revised {
            for handle in &mut built {
                handle.core_region = handle.region;
                handle.region = None;
                if let Some(region) = &mut handle.core_region {
                    region.feather = 0.025;
                }
            }
        }
        append(handles, built, index, Some(side), &[]);
    }
}

fn build_handles<'a>(face: &FaceRecipe, ctx: &FaceContext<'a>, people: &[FeatureRegion]) -> Vec<BuiltHandle<'a>> {
    let mut handles = Vec::new();
    for (index, &key) in FACE_KEYS.iter().enumerate() {
        let Some(make) = builder(key) else { continue };
        let stages = route(face, index);
        let Some(group) = stages.iter().find_map(|stage| match stage {
            Stage::F2(group) => Some(*group),
            _ => None,
        }) else { continue };
        let input = |side| {
            let raw = face.value(index, side) / 100.0;
            if ctx.topo.reference_tables && (uses_contour_rule(face, key, raw) || uses_feature_blobs(face, key, raw)) {
                return 0.0;
            }
            feature_input(face, key, raw)
        };
        let input = KeyInput { left: input(Side::Left), right: input(Side::Right) };
        if input.left == 0.0 && input.right == 0.0 {
            continue;
        }
        if key == "eyeSize" {
            build_eye_size(&mut handles, face, index, ctx, make, input);
            continue;
        }
        if key == "faceWidth" {
            build_width(&mut handles, face, index, ctx, make, people);
            continue;
        }
        let mut built = make(ctx, input);
        localize_feature(key, &mut built, ctx);
        append(&mut handles, built, index, None, if group == "portrait" { people } else { &[] });
    }
    handles
}

fn width_reference(face: &FaceRecipe) -> Option<FaceRecipe> {
    let baseline = face.face_width_baseline?;
    let index = key_index("faceWidth");
    if !face.unlinked[index] {
        return None;
    }
    let left = face.geometry_version(PairedGeometry::FaceWidth, Side::Left) == 4.0;
    let right = face.geometry_version(PairedGeometry::FaceWidth, Side::Right) == 4.0;
    if left == right {
        return None;
    }
    let mut reference = face.clone();
    if left {
        reference.face_width_version = Some(baseline.left.version);
        reference.values[index] = baseline.left.value;
    } else {
        reference.face_width_right_version = Some(baseline.right.version);
        reference.right[index] = Some(baseline.right.value);
    }
    reference.face_width_baseline = None;
    Some(reference)
}

fn apply_group(data: &mut [f32], mask: &Segmentation, actual: &[&BuiltHandle<'_>], reference: Option<&[&BuiltHandle<'_>]>) -> Result<(), crate::Error> {
    if actual.is_empty() {
        return Ok(());
    }
    let basis = reference.unwrap_or(actual);
    let bounds @ [left, right, top, bottom] = basis.iter().fold(
        [f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY],
        |[left, right, top, bottom], built| {
            let [x, y] = built.handle.geometry.centre;
            let [rx, ry] = built.handle.geometry.radius;
            [js_min(left, x - rx), js_max(right, x + rx), js_min(top, y - ry), js_max(bottom, y + ry)]
        },
    );
    let basis_handles: Vec<_> = basis.iter().map(|built| built.handle.clone()).collect();
    let (grid, weighted) = build_handle_weights(mask, &basis_handles, bounds)?;
    let tamed = if reference.is_some() {
        actual.iter().map(|built| {
            let index = basis.iter().position(|candidate| candidate.control == built.control)
                .expect("retouch_face_width_reference_missing_control");
            weighted[index].clone()
        }).collect()
    } else {
        weighted
    };
    for cell in data.chunks_exact_mut(2) {
        let (x, y) = (cell[0] as f64, cell[1] as f64);
        if x < left || x > right || y < top || y > bottom {
            continue;
        }
        let weight = sample_weight(&grid, x, y);
        if weight == 0.0 {
            continue;
        }
        let [sx, sy] = compose_handles(x, y, &tamed);
        cell[0] = js_max(0.0, js_min(1.0, x + (sx - x) * weight)) as f32;
        cell[1] = js_max(0.0, js_min(1.0, y + (sy - y) * weight)) as f32;
    }
    Ok(())
}

pub fn apply(data: &mut [f32], frame: &FaceFrame<'_>) -> Result<(), crate::Error> {
    let Some(ctx) = FaceContext::new(frame.points, frame.detection, frame.topo) else { return Ok(()) };
    let people = super::protection::regions(frame.detection, frame.face.selected, ctx.topo);
    let handles = build_handles(frame.face, &ctx, &people);
    let reference = width_reference(frame.face).map(|face| build_handles(&face, &ctx, &people));
    let face: Vec<_> = handles.iter().filter(|h| h.handle.mask_kind.is_none()).collect();
    let basis = reference.as_ref().map(|handles| {
        handles.iter().filter(|h| h.handle.mask_kind.is_none()).collect::<Vec<_>>()
    });
    apply_group(data, &frame.mask, &face, basis.as_deref())?;
    for zoom in [false, true] {
        let group: Vec<_> = handles.iter().filter(|h| h.handle.mask_kind == Some(MaskKind::Head)
            && (h.handle.group == Some("headZoom")) == zoom).collect();
        apply_group(data, &frame.mask, &group, None)?;
    }
    let skin: Vec<_> = handles.iter().filter(|h| h.handle.mask_kind == Some(MaskKind::Skin)).collect();
    let mut groups = Vec::new();
    for built in &skin {
        let key = built.handle.group;
        if !groups.contains(&key) {
            groups.push(key);
            let group: Vec<_> = skin.iter().copied().filter(|h| h.handle.group == key).collect();
            apply_group(data, &frame.mask, &group, None)?;
        }
    }
    Ok(())
}
