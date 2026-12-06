use super::{landmark, table, Builder};
use crate::detection::Point;
use crate::face::context::{At, FaceContext};
use crate::face::handle::{FeatureRegion, Handle, MaskKind};
use crate::face::mask::probability;
use crate::js::{js_hypot, js_max, js_min};

const VISIBILITY: f64 = 0.5;

fn axis(ctx: &FaceContext<'_>) -> [f64; 2] {
    let [a, b] = ctx.topo.width_ends.map(|i| ctx.points[i]);
    let dx = (b[0] - a[0]) * ctx.width;
    let dy = (b[1] - a[1]) * ctx.height;
    let length = js_hypot(dx, dy);
    let length = if length == 0.0 || length.is_nan() { 1.0 } else { length };
    [dx / length, dy / length]
}

fn offset(ctx: &FaceContext<'_>, origin: &At, u: f64, v: f64) -> [f64; 2] {
    let [c, s] = axis(ctx);
    let [x, y] = ctx.at(origin);
    [x + (u * c - v * s) * ctx.face_width / ctx.width, y + (u * s + v * c) * ctx.face_width / ctx.height]
}

fn rect(ctx: &FaceContext<'_>, centre: [f64; 2], half_size: [f64; 2], feather: f64) -> FeatureRegion {
    let [c, s] = axis(ctx);
    FeatureRegion {
        centre, half_size, feather,
        axes: [[ctx.width * c / ctx.face_width, ctx.height * s / ctx.face_width],
            [-ctx.width * s / ctx.face_width, ctx.height * c / ctx.face_width]],
    }
}

fn feature_guards(ctx: &FaceContext<'_>) -> Vec<FeatureRegion> {
    let [c, s] = axis(ctx);
    let nose = landmark("noseTip");
    let [x, y] = ctx.at(&nose);
    let eye = table("eyeRing").items();
    let brow = table("browRing").items();
    [&eye[0], &eye[1], &brow[0], &brow[1], table("noseRing"), table("lipsOuter")].into_iter().map(|ring| {
        let mut u0 = f64::INFINITY;
        let mut u1 = f64::NEG_INFINITY;
        let mut v0 = f64::INFINITY;
        let mut v1 = f64::NEG_INFINITY;
        for index in ring.items() {
            let [px, py] = ctx.points[index.num() as usize];
            let px = (px - x) * ctx.width;
            let py = (py - y) * ctx.height;
            let u = (px * c + py * s) / ctx.face_width;
            let v = (-px * s + py * c) / ctx.face_width;
            (u0, u1, v0, v1) = (js_min(u0, u), js_max(u1, u), js_min(v0, v), js_max(v1, v));
        }
        rect(ctx, offset(ctx, &nose, (u0 + u1) / 2.0, (v0 + v1) / 2.0),
            [(u1 - u0) / 2.0 + 0.005, (v1 - v0) / 2.0 + 0.005], 0.06)
    }).collect()
}

fn above_chin(ctx: &FaceContext<'_>) -> FeatureRegion {
    rect(ctx, offset(ctx, &landmark("chin"), 0.0, -0.55), [0.55, 0.55], 0.04)
}

fn visible(point: &Point) -> bool {
    point.visibility.unwrap_or(0.0) > VISIBILITY
}

fn skin_handle(ctx: &FaceContext<'_>, handle: &mut Handle<'_>) {
    let [x, y] = handle.geometry.centre;
    let wrists = ctx.pose.into_iter().flat_map(|pose| [15, 16].iter().filter_map(|&i| pose.get(i)));
    let near = ctx.wrists.iter().chain(wrists).any(|w| visible(w) && js_hypot(w.x - x, w.y - y) < 0.12);
    handle.geometry.confidence = if near { 0.0 } else { 1.0 };
    handle.mask_kind = Some(MaskKind::Skin);
    handle.flat_radius = 0.25;
}

fn with_guards<'a>(key: &'static str, mut handles: Vec<Handle<'a>>, guards: Vec<FeatureRegion>) -> Vec<Handle<'a>> {
    for handle in &mut handles {
        handle.group = Some(key);
        handle.protected_regions.clone_from(&guards);
    }
    handles
}

fn neck_edge(ctx: &FaceContext<'_>, side: f64, depth: f64) -> Option<f64> {
    let Some(mask) = ctx.segmentation else { return Some(0.34) };
    let mut last = None;
    let mut u = 0.0;
    while u <= 0.6 {
        let [x, y] = offset(ctx, &landmark("chin"), side * u, depth);
        if js_max(probability(&mask, 2, x, y), probability(&mask, 3, x, y)) < 0.5 {
            break;
        }
        last = Some(u);
        u += 0.01;
    }
    last.filter(|&edge| edge >= 0.08)
}

fn neck<'a>(ctx: &FaceContext<'a>, key: &'static str, amount: f64, left: bool) -> Vec<Handle<'a>> {
    let index = if left { 11 } else { 12 };
    let Some(p) = ctx.pose.and_then(|pose| pose.get(index)).filter(|p| visible(p)) else { return Vec::new() };
    if amount == 0.0 { return Vec::new() }
    let shoulder = At::Point([p.x, p.y]);
    let [c, s] = axis(ctx);
    let [u, v] = ctx.delta(&landmark("chin"), &shoulder);
    let length = -u * s + v * c;
    if length < 0.25 { return Vec::new() }
    let side = if left { 1.0 } else { -1.0 };
    let depth = js_min(0.45 * length, 0.32);
    let Some(edge) = neck_edge(ctx, side, depth) else { return Vec::new() };
    let anchor = At::Point(offset(ctx, &landmark("chin"), side * edge, depth));
    let [u, v] = ctx.delta(&anchor, &shoulder);
    let radius = js_min(js_min(0.28, 0.45 * length), 0.8 * js_hypot(u, v));
    let step = js_min(0.06, 0.3 * radius) * amount * side;
    let mut handle = Handle::from(ctx.translate(&anchor, step * c, step * s, radius));
    skin_handle(ctx, &mut handle);
    with_guards(key, vec![handle], vec![above_chin(ctx)])
}

fn double_chin<'a>(ctx: &FaceContext<'a>, amount: f64) -> Vec<Handle<'a>> {
    let [c, s] = axis(ctx);
    let chin = landmark("chin");
    let up = 0.045 * amount;
    let mut handles = vec![ctx.translate(&At::Point(offset(ctx, &chin, 0.0, 0.17)), s * up, -c * up, 0.2).into()];
    handles.extend([-1.0, 1.0].map(|side| {
        let inward = -side * 0.02 * amount;
        Handle::from(ctx.translate(&At::Point(offset(ctx, &chin, side * 0.14, 0.13)),
            inward * c + s * 0.02 * amount, inward * s - c * 0.02 * amount, 0.14))
    }));
    for handle in &mut handles {
        skin_handle(ctx, handle);
    }
    with_guards("doubleChin", handles, vec![above_chin(ctx)])
}

fn head_zoom<'a>(ctx: &FaceContext<'a>, amount: f64) -> Vec<Handle<'a>> {
    let top = ctx.at(&landmark("foreheadTop"));
    let chin = ctx.at(&landmark("chin"));
    let centre = At::Point([0, 1].map(|i| top[i] + (chin[i] - top[i]) * 0.6));
    let radius = [11, 12].iter().filter_map(|&i| ctx.pose?.get(i)).filter(|p| visible(p)).fold(1.3, |radius, p| {
        let [u, v] = ctx.delta(&centre, &At::Point([p.x, p.y]));
        js_min(radius, 0.85 * js_hypot(u, v))
    });
    if radius < 0.5 { return Vec::new() }
    let mut handle = Handle::from(ctx.grow(&centre, 0.1 * amount, radius));
    handle.flat_radius = 0.65;
    handle.mask_kind = Some(MaskKind::Head);
    let guard = rect(ctx, offset(ctx, &landmark("chin"), 0.0, 1.5), [4.0, 1.5], 0.15);
    with_guards("headZoom", vec![handle], vec![guard])
}

pub fn builder(key: &str) -> Option<Builder> {
    let make: Builder = match key {
        "neckLeft" => |ctx, input| neck(ctx, "neckLeft", input.left, true),
        "neckRight" => |ctx, input| neck(ctx, "neckRight", input.left, false),
        "doubleChin" => |ctx, input| double_chin(ctx, input.left),
        "cheekPlump" => |ctx, input| with_guards("cheekPlump", table("cheekPlump").items().iter()
            .map(|index| ctx.grow(&At::Landmark(index.num() as usize), 0.14 * input.left, 0.17).into()).collect(), feature_guards(ctx)),
        "foreheadPlump" => |ctx, input| {
            let centre = At::Point(ctx.mid(&[landmark("foreheadTop"), landmark("betweenBrows")]));
            with_guards("foreheadPlump", vec![ctx.grow(&centre, 0.12 * input.left, 0.2).into()], feature_guards(ctx))
        },
        "headZoom" => |ctx, input| head_zoom(ctx, input.left),
        _ => return None,
    };
    Some(make)
}
