//! 체형 머리 크기. 눈 중심에서 머리카락까지 같은 비율로 움직이고 턱 아래에서 감쇠한다.

use crate::detection::Detection;
use crate::face::context::{At, FaceContext};
use crate::face::mask::smooth;
use crate::face::topology::Topology;
use crate::js::{js_hypot, js_max, js_min};

const HEAD_SCALE: f64 = 0.1;
const FULL: f64 = 1.6;
const ZERO: f64 = 3.4;
const NECK_FADE: f64 = 0.6;

fn smooth_between(start: f64, end: f64, value: f64) -> f64 {
    smooth((value - start) / (end - start))
}

pub(crate) fn apply_body_head_size(data: &mut [f32], amount: f64, selected: usize, detection: Option<&Detection>) {
    if amount == 0.0 { return; }
    let Some(detection) = detection else { return };
    let Some(points) = detection.faces.get(selected) else { return };
    let topo = Topology::mediapipe_478();
    let Some(ctx) = FaceContext::new(points, detection, topo) else { return };
    let [outer_r, outer_l] = topo.eye_outer;
    let [inner_r, inner_l] = topo.eye_inner;
    let eyes = ctx.mid(&[outer_r, outer_l, inner_r, inner_l].map(At::Landmark));
    let chin = (points[topo.chin][1] - eyes[1]) * ctx.height / ctx.face_width;
    if !(chin > 0.0) { return; }
    let k = js_max(-1.0, js_min(1.0, amount)) * HEAD_SCALE;
    for cell in data.chunks_exact_mut(2) {
        let (x, y) = (cell[0] as f64, cell[1] as f64);
        let (dx, dy) = (x - eyes[0], y - eyes[1]);
        let below = dy * ctx.height / ctx.face_width;
        let radius = js_hypot(dx * ctx.width / ctx.face_width, below);
        let weight = (1.0 - smooth_between(FULL, ZERO, radius)) * (1.0 - smooth_between(chin, chin + NECK_FADE, below));
        if weight == 0.0 { continue; }
        cell[0] = js_max(0.0, js_min(1.0, x - k * weight * dx)) as f32;
        cell[1] = js_max(0.0, js_min(1.0, y - k * weight * dy)) as f32;
    }
}
