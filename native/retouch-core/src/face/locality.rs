//! Feature regions in the eye-aligned basis of face/locality.ts.

use crate::face::context::{At, FaceContext};
use crate::face::handle::{FeatureRegion, Handle};
use crate::js::{js_hypot, js_max, js_min};
use crate::tables::generated::{MEDIAPIPE_478, Value};

fn pair(table: &'static Value, key: &str) -> [usize; 2] {
    let indices = table.get(key).unwrap().items();
    [indices[0].num() as usize, indices[1].num() as usize]
}

fn frame(ctx: &FaceContext<'_>) -> [f64; 2] {
    let outer = pair(&MEDIAPIPE_478, "eyeOuter");
    let inner = pair(&MEDIAPIPE_478, "eyeInner");
    let [a, b] = [0, 1].map(|i| ctx.mid(&[At::Landmark(outer[i]), At::Landmark(inner[i])]));
    let dx = (b[0] - a[0]) * ctx.width;
    let dy = (b[1] - a[1]) * ctx.height;
    let length = js_hypot(dx, dy);
    if length > 0.001 { [dx / length, dy / length] } else { [1.0, 0.0] }
}

fn region_of(ctx: &FaceContext<'_>, ring: &Value, [c, s]: [f64; 2], feather: f64) -> FeatureRegion {
    let mut left = f64::INFINITY;
    let mut right = f64::NEG_INFINITY;
    let mut top = f64::INFINITY;
    let mut bottom = f64::NEG_INFINITY;
    for index in ring.items() {
        let [x, y] = ctx.at(&At::Landmark(index.num() as usize));
        let u = x * ctx.width * c + y * ctx.height * s;
        let v = -x * ctx.width * s + y * ctx.height * c;
        left = js_min(left, u);
        right = js_max(right, u);
        top = js_min(top, v);
        bottom = js_max(bottom, v);
    }
    let (cu, cv) = ((left + right) / 2.0, (top + bottom) / 2.0);
    FeatureRegion {
        centre: [(cu * c - cv * s) / ctx.width, (cu * s + cv * c) / ctx.height],
        axes: [[ctx.width * c / ctx.face_width, ctx.height * s / ctx.face_width],
            [-ctx.width * s / ctx.face_width, ctx.height * c / ctx.face_width]],
        half_size: [(right - left) / (2.0 * ctx.face_width) + 0.005, (bottom - top) / (2.0 * ctx.face_width) + 0.005],
        feather,
    }
}

fn feature_rings() -> [&'static Value; 6] {
    let table = &MEDIAPIPE_478;
    let brow = table.get("browRing").unwrap().items();
    let eye = table.get("eyeRing").unwrap().items();
    [&brow[0], &brow[1], &eye[0], &eye[1], table.get("noseRing").unwrap(), table.get("lipsOuter").unwrap()]
}

pub fn protect_facial_features(handles: &mut [Handle<'_>], ctx: &FaceContext<'_>) {
    let basis = frame(ctx);
    let regions: Vec<_> = feature_rings().iter().map(|ring| region_of(ctx, ring, basis, 0.06)).collect();
    for handle in handles {
        handle.protected_regions.clone_from(&regions);
    }
}

pub fn localize_feature<'a>(key: &'static str, handles: &mut [Handle<'a>], ctx: &FaceContext<'a>) {
    if handles.is_empty() {
        return;
    }
    let active = match key {
        key if key.starts_with("brow") => 0..2,
        key if key.starts_with("eye") && key != "eyeLevel" && key != "eyeBalance" => 2..4,
        key if key.starts_with("nose") => 4..5,
        key if super::route::handle_group(key) == "mouth" => 5..6,
        _ => return,
    };
    let basis @ [c, s] = frame(ctx);
    let rings = feature_rings();
    let regions: Vec<_> = rings[active.clone()].iter().map(|ring| region_of(ctx, ring, basis, 0.14)).collect();
    let protected: Vec<_> = rings.iter().enumerate().filter(|(i, _)| !active.contains(i))
        .map(|(_, ring)| region_of(ctx, ring, basis, 0.06)).collect();
    let (w, h) = (ctx.width, ctx.height);
    for handle in handles {
        let g = &mut handle.geometry;
        let distance = |region: &FeatureRegion| {
            js_hypot((region.centre[0] - g.centre[0]) * w, (region.centre[1] - g.centre[1]) * h)
        };
        let region = regions.iter().skip(1).fold(&regions[0], |nearest, next| {
            if distance(next) < distance(nearest) { next } else { nearest }
        });
        handle.region = Some(*region);
        handle.protected_regions.clone_from(&protected);
        handle.group = Some(key);
        handle.skin_mask = ctx.segmentation;
        let [dx, dy] = g.translation;
        g.translation = [(dx * w * c - dy * h * s) / w, (dx * w * s + dy * h * c) / h];
        if let Some([a, b, d, e]) = g.matrix {
            let (b, d) = (b * w / h, d * h / w);
            g.matrix = Some([
                c * c * a - c * s * (b + d) + s * s * e,
                (c * s * (a - e) + c * c * b - s * s * d) * h / w,
                (c * s * (a - e) + c * c * d - s * s * b) * w / h,
                s * s * a + c * s * (b + d) + c * c * e,
            ]);
        }
    }
}
