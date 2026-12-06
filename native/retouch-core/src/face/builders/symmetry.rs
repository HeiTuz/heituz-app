//! The symmetry builders of face/symmetry.ts: mirroring, eye levelling and eye balancing.

use crate::face::context::{At, FaceContext, Side};
use crate::face::handle::Handle;
use crate::js::{js_hypot, js_max, js_min};

use super::{Builder, together};

const MAX_PULL: f64 = 0.08;
const TURNED_RATIO: f64 = 0.55;
const FRONTAL_RATIO: f64 = 0.85;

/// Mirroring a turned face pulls the near side onto the far side's foreshortened shape, so it fades out as the head turns.
fn frontalness(ctx: &FaceContext<'_>) -> f64 {
    let nose = At::Landmark(ctx.topo.nose_tip);
    let distances = ctx.topo.width_ends.map(|index| {
        let delta = ctx.delta(&nose, &At::Landmark(index));
        js_hypot(delta[0], delta[1])
    });
    let near = js_min(distances[0], distances[1]);
    let far = js_max(distances[0], distances[1]);
    let ratio = near / if far == 0.0 { 1.0 } else { far };
    js_max(0.0, js_min(1.0, (ratio - TURNED_RATIO) / (FRONTAL_RATIO - TURNED_RATIO)))
}

fn face_axis(ctx: &FaceContext<'_>) -> ([f64; 2], [f64; 2], [f64; 2]) {
    let top = ctx.at(&At::Landmark(ctx.topo.forehead_top));
    let chin = ctx.at(&At::Landmark(ctx.topo.chin));
    let origin = ctx.mid(&[At::Landmark(ctx.topo.forehead_top), At::Landmark(ctx.topo.nose_tip), At::Landmark(ctx.topo.chin)]);
    (top, chin, origin)
}

/// Where a landmark sits relative to the face centre, in face widths.
fn offset_of(ctx: &FaceContext<'_>, index: usize) -> [f64; 2] {
    let (_, _, origin) = face_axis(ctx);
    let p = ctx.at(&At::Landmark(index));
    [(p[0] - origin[0]) * ctx.width / ctx.face_width, (p[1] - origin[1]) * ctx.height / ctx.face_width]
}

/// The person's left point mirrored onto the face axis, in face widths.
fn mirror_of(ctx: &FaceContext<'_>, index: usize) -> [f64; 2] {
    let (top, chin, origin) = face_axis(ctx);
    let ax = (chin[0] - top[0]) * ctx.width;
    let ay = (chin[1] - top[1]) * ctx.height;
    let length = { let norm = js_hypot(ax, ay); if norm == 0.0 { 1.0 } else { norm } };
    let p = ctx.at(&At::Landmark(index));
    let qx = (p[0] - origin[0]) * ctx.width;
    let qy = (p[1] - origin[1]) * ctx.height;
    let along = (qx * ax + qy * ay) / length;
    let foot_x = ax / length * along;
    let foot_y = ay / length * along;
    [(2.0 * foot_x - qx) / ctx.face_width, (2.0 * foot_y - qy) / ctx.face_width]
}

/// The right point moves to where the mirrored left point lies: zero for a symmetric face, so low values stay gentle.
fn pull_to_mirror<'a>(ctx: &FaceContext<'a>, amount: f64) -> Vec<Handle<'a>> {
    ctx.topo.mirror_pairs
        .iter()
        .map(|&[right, left]| {
            let target = mirror_of(ctx, left);
            let own = offset_of(ctx, right);
            let u = (target[0] - own[0]) * amount;
            let v = (target[1] - own[1]) * amount;
            let norm = js_hypot(u, v);
            let size = { let capped = js_min(MAX_PULL, norm); if capped == 0.0 { 1e-6 } else { capped } };
            let scale = js_min(1.0, MAX_PULL / if norm == 0.0 { 1.0 } else { norm });
            Handle::from(ctx.translate(&At::Landmark(right), u * scale, v * scale, js_max(0.16, size * 2.3)))
        })
        .collect()
}

fn eye_centre(ctx: &FaceContext<'_>, side: Side) -> At {
    let topo = &ctx.topo;
    let points = [
        side.index(topo.eye_outer[0], topo.eye_outer[1]),
        side.index(topo.eye_inner[0], topo.eye_inner[1]),
        side.index(topo.eye_lid_upper[0], topo.eye_lid_upper[1]),
        side.index(topo.eye_lid_lower[0], topo.eye_lid_lower[1]),
    ];
    At::Point(ctx.mid(&points.map(At::Landmark)))
}

fn eye_span(ctx: &FaceContext<'_>, side: Side) -> f64 {
    let outer = side.index(ctx.topo.eye_outer[0], ctx.topo.eye_outer[1]);
    let inner = side.index(ctx.topo.eye_inner[0], ctx.topo.eye_inner[1]);
    let span = ctx.delta(&At::Landmark(outer), &At::Landmark(inner));
    js_hypot(span[0], span[1])
}

fn flat_grow<'a>(ctx: &FaceContext<'a>, at: &At, scale: f64, radius: f64) -> Handle<'a> {
    let mut handle = Handle::from(ctx.grow(at, scale, radius));
    handle.flat_radius = 0.85;
    handle
}

pub fn builder(key: &str) -> Option<Builder> {
    let build: Builder = match key {
        "faceSymmetry" => |ctx, input| pull_to_mirror(ctx, input.left * frontalness(ctx)),
        "eyeLevel" => |ctx, input| {
            let right = ctx.at(&eye_centre(ctx, Side { sx: -1, value: 1.0 }));
            let left = ctx.at(&eye_centre(ctx, Side { sx: 1, value: 1.0 }));
            let level = (right[1] + left[1]) / 2.0;
            together(input.left, |side| {
                let own = if side.sx < 0 { right } else { left };
                Handle::from(ctx.translate(&eye_centre(ctx, side), 0.0, (level - own[1]) * ctx.height / ctx.face_width * side.value, 0.19))
            })
            .collect()
        },
        "eyeBalance" => |ctx, input| {
            let spans = [eye_span(ctx, Side { sx: -1, value: 1.0 }), eye_span(ctx, Side { sx: 1, value: 1.0 })];
            let big = js_max(spans[0], spans[1]);
            together(input.left, |side| {
                let span = if side.sx < 0 { spans[0] } else { spans[1] };
                flat_grow(ctx, &eye_centre(ctx, side), (1.0 - span / big) * side.value, 0.19)
            })
            .collect()
        },
        _ => return None,
    };
    Some(build)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::face::topology::Topology;

    /// Hand-built context: the width ends 0.45 and 0.55 face widths from the nose tip, so the near/far ratio is 0.45 / 0.55. The TS
    /// golden never distinguishes near = min(d0, d1) from its swap, so the value is pinned (recorded bits).
    #[test]
    fn frontalness_uses_the_nearer_width_end() {
        let mut topo = Topology::mediapipe_478().clone();
        topo.width_ends = [0, 1];
        topo.nose_tip = 2;
        let points = [[0.4, 0.5], [0.6, 0.5], [0.49, 0.5]];
        let ctx = FaceContext {
            points: &points, topo: &topo, pose: None, segmentation: None, wrists: Vec::new(),
            width: 1000.0, height: 1000.0, face_width: 200.0, centre_x: 0.5,
        };
        let frontal = frontalness(&ctx);
        // Recorded from the unmutated build (f64 bits); the swapped max gives ratio 0.55 / 0.45 and saturates at 1.0.
        assert_eq!(frontal.to_bits(), 4606227109788150934);
        assert!(frontal > 0.0 && frontal < 1.0);
    }

    /// MAX_PULL caps each mirror pull at 0.08 face widths. The golden has no pull strong enough to reach the cap, so a hand-built
    /// asymmetric face drives the pull to norm 0.5 and pins the capped, translated handle (recorded bits).
    #[test]
    fn pull_to_mirror_caps_at_max_pull() {
        let mut topo = Topology::mediapipe_478().clone();
        topo.mirror_pairs = vec![[1, 2]];
        topo.forehead_top = 3;
        topo.chin = 4;
        topo.nose_tip = 5;
        let points = [[0.5, 0.5], [0.7, 0.5], [0.2, 0.5], [0.5, 0.4], [0.5, 0.6], [0.5, 0.5]];
        let ctx = FaceContext {
            points: &points, topo: &topo, pose: None, segmentation: None, wrists: Vec::new(),
            width: 1000.0, height: 1000.0, face_width: 200.0, centre_x: 0.5,
        };
        let handles = pull_to_mirror(&ctx, 1.0);
        assert_eq!(handles.len(), 1);
        // Recorded from the unmutated build (f64 bits): the pull of norm 0.5 capped at MAX_PULL = 0.08, scaled by face_width / width.
        assert_eq!(handles[0].geometry.translation[0].to_bits(), 4580268907426851324);
        assert_eq!(handles[0].geometry.translation[1], 0.0);
    }
}
