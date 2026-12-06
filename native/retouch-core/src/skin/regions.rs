//! Port of ui/src/lib/retouch/skinRegions.ts: forehead, glabella, crow's feet, smile and marionette
//! strips, lips, iris and eye whites.

use crate::skin::geometry::{blur_plane, face_width, fill_disc, fill_polygon, grow, ring, Plane, Pt};
use crate::skin::mask::topology;
use super::js::js_hypot;

/// skinRegions.ts Frame: the face axes in pixels plus the topology the polygons read.
struct Frame {
    u: Pt,
    v: Pt,
    fw: f64,
}

fn frame_of(face: &[[f64; 2]], width: usize, height: usize) -> Frame {
    let topo = topology();
    let pt = |index: usize| [face[index][0] * width as f64, face[index][1] * height as f64];
    let a = pt(topo.width_ends[0]);
    let b = pt(topo.width_ends[1]);
    let fw_raw = js_hypot(b[0] - a[0], b[1] - a[1]);
    let fw = if fw_raw == 0.0 { 1.0 } else { fw_raw };
    Frame { u: [(b[0] - a[0]) / fw, (b[1] - a[1]) / fw], v: [-((b[1] - a[1]) / fw), (b[0] - a[0]) / fw], fw }
}

/// Moves a point by a along the face's horizontal and b along its vertical, both in face widths.
fn shift(f: &Frame, p: Pt, a: f64, b: f64) -> Pt {
    [p[0] + (f.u[0] * a + f.v[0] * b) * f.fw, p[1] + (f.u[1] * a + f.v[1] * b) * f.fw]
}

fn strip(f: &Frame, from: Pt, to: Pt, half: f64) -> Vec<Pt> {
    let dx = to[0] - from[0];
    let dy = to[1] - from[1];
    let len = js_hypot(dx, dy);
    let len = if len == 0.0 { 1.0 } else { len };
    let nx = (-dy / len) * half * f.fw;
    let ny = (dx / len) * half * f.fw;
    [[from[0] + nx, from[1] + ny], [to[0] + nx, to[1] + ny], [to[0] - nx, to[1] - ny], [from[0] - nx, from[1] - ny]].to_vec()
}

fn forehead_polygon(face: &[[f64; 2]], f: &Frame, width: usize, height: usize) -> Vec<Pt> {
    let topo = topology();
    let pt = |i: usize| [face[i][0] * width as f64, face[i][1] * height as f64];
    let lower: Vec<Pt> = topo.brow_upper_row.iter().map(|&i| shift(f, pt(i), 0.0, -0.03)).collect();
    let upper: Vec<Pt> = topo.forehead_top_edge.iter().map(|&i| shift(f, pt(i), 0.0, 0.005)).collect();
    [&lower[..], &upper[..]].concat()
}

fn glabella_polygon(face: &[[f64; 2]], f: &Frame, width: usize, height: usize) -> Vec<Pt> {
    let topo = topology();
    let pt = |i: usize| [face[i][0] * width as f64, face[i][1] * height as f64];
    let a = pt(topo.brow_inner_upper[0]);
    let b = pt(topo.brow_inner_upper[1]);
    let mid = [(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0];
    let half = 0.045f64.max((js_hypot(a[0] - b[0], a[1] - b[1]) / f.fw / 2.0) * 1.15);
    [shift(f, mid, -half, -0.09), shift(f, mid, half, -0.09), shift(f, mid, half, 0.05), shift(f, mid, -half, 0.05)].to_vec()
}

fn crow_polygon(face: &[[f64; 2]], f: &Frame, outer: usize, inner: usize, width: usize, height: usize) -> Vec<Pt> {
    let o = [face[outer][0] * width as f64, face[outer][1] * height as f64];
    let i = [face[inner][0] * width as f64, face[inner][1] * height as f64];
    let len = js_hypot(o[0] - i[0], o[1] - i[1]);
    let len = if len == 0.0 { 1.0 } else { len };
    let dir = [(o[0] - i[0]) / len, (o[1] - i[1]) / len];
    let at = |along: f64, across: f64| [o[0] + (dir[0] * along + f.v[0] * across) * f.fw, o[1] + (dir[1] * along + f.v[1] * across) * f.fw];
    [at(0.005, -0.035), at(0.11, -0.075), at(0.16, 0.0), at(0.12, 0.1), at(0.005, 0.045)].to_vec()
}

/// Which side of the face a point is on: +1 toward the face's right edge, -1 toward its left.
fn side_of(face: &[[f64; 2]], f: &Frame, p: Pt, width: usize, height: usize) -> f64 {
    let nose = [face[topology().nose_base][0] * width as f64, face[topology().nose_base][1] * height as f64];
    if (p[0] - nose[0]) * f.u[0] + (p[1] - nose[1]) * f.u[1] >= 0.0 { 1.0 } else { -1.0 }
}

fn nearest_corner(face: &[[f64; 2]], _f: &Frame, p: Pt, width: usize, height: usize) -> Pt {
    let topo = topology();
    let corner = |i: usize| [face[i][0] * width as f64, face[i][1] * height as f64];
    let a = corner(topo.mouth_corner[0]);
    let b = corner(topo.mouth_corner[1]);
    let da = js_hypot(a[0] - p[0], a[1] - p[1]);
    let db = js_hypot(b[0] - p[0], b[1] - p[1]);
    if da <= db { a } else { b }
}

fn fold_polygons(face: &[[f64; 2]], f: &Frame, width: usize, height: usize) -> (Vec<Vec<Pt>>, Vec<Vec<Pt>>) {
    let topo = topology();
    let mut smile = Vec::new();
    let mut marionette = Vec::new();
    for index in [topo.nostrils[0], topo.nostrils[1]] {
        let base = [face[index][0] * width as f64, face[index][1] * height as f64];
        let corner = nearest_corner(face, f, base, width, height);
        let side = side_of(face, f, base, width, height);
        smile.push(strip(f, shift(f, base, side * 0.035, 0.0), shift(f, corner, side * 0.035, 0.015), 0.04));
        marionette.push(strip(f, shift(f, corner, side * 0.01, 0.035), shift(f, corner, side * 0.02, 0.2), 0.035));
    }
    (smile, marionette)
}

fn subtract(plane: &mut Plane, hole: &Plane) {
    for i in 0..plane.data.len() {
        plane.data[i] *= 1.0 - hole.data[i];
    }
}

fn iris_discs(face: &[[f64; 2]], _f: &Frame, scale: f64, width: usize, height: usize) -> Plane {
    let topo = topology();
    let mut discs = Plane::new(width, height);
    for side in 0..2 {
        let center_index = topo.iris[side];
        let c = [face[center_index][0] * width as f64, face[center_index][1] * height as f64];
        let sum: f64 = topo.iris_ring[side].iter().map(|&i| js_hypot(face[i][0] * width as f64 - c[0], face[i][1] * height as f64 - c[1])).sum();
        fill_disc(&mut discs, c, sum / topo.iris_ring[side].len() as f64 * scale, 1.0);
    }
    discs
}

fn eye_parts(face: &[[f64; 2]], f: &Frame, width: usize, height: usize) -> (Plane, Plane) {
    let topo = topology();
    let mut eye = Plane::new(width, height);
    for side in 0..2 {
        let grown = grow(&ring(face, &topo.rings.eyes[side], width, height), 0.96, 0.86);
        fill_polygon(&mut eye, &grown, 1.0);
    }
    let mut iris = iris_discs(face, f, 1.0, width, height);
    let mut guard = iris_discs(face, f, 1.15, width, height);
    let soft = (f.fw * 0.004).max(1.0);
    blur_plane(&mut eye, soft);
    blur_plane(&mut iris, soft * 0.6);
    blur_plane(&mut guard, soft * 0.6);
    let mut whites = eye.clone();
    subtract(&mut whites, &guard);
    for i in 0..iris.data.len() {
        iris.data[i] *= eye.data[i];
    }
    (iris, whites)
}

fn lip_plane(face: &[[f64; 2]], f: &Frame, gate: &Plane, width: usize, height: usize) -> Plane {
    let topo = topology();
    let mut lips = Plane::new(width, height);
    let grown = grow(&ring(face, &topo.rings.lips_outer, width, height), 0.97, 0.95);
    fill_polygon(&mut lips, &grown, 1.0);
    let mut mouth = Plane::new(width, height);
    let inner = grow(&ring(face, &topo.rings.lips_inner, width, height), 1.1, 1.3);
    fill_polygon(&mut mouth, &inner, 1.0);
    blur_plane(&mut lips, (f.fw * 0.004).max(1.0));
    blur_plane(&mut mouth, (f.fw * 0.004).max(1.0));
    subtract(&mut lips, &mouth);
    for i in 0..lips.data.len() {
        lips.data[i] *= gate.data[i];
    }
    lips
}

/// The skin weight before the broad R6 protection, minus a tight cut-out of eyes, brows and lips.
fn wrinkle_gate(face: &[[f64; 2]], open: &Plane, f: &Frame, width: usize, height: usize) -> Plane {
    let topo = topology();
    let mut hole = Plane::new(width, height);
    for side in 0..2 {
        let grown = grow(&ring(face, &topo.rings.eyes[side], width, height), 1.08, 1.5);
        fill_polygon(&mut hole, &grown, 1.0);
    }
    for side in 0..2 {
        let grown = grow(&ring(face, &topo.rings.brows[side], width, height), 1.02, 1.3);
        fill_polygon(&mut hole, &grown, 1.0);
    }
    let lips = grow(&ring(face, &topo.rings.lips_outer, width, height), 1.08, 1.15);
    fill_polygon(&mut hole, &lips, 1.0);
    blur_plane(&mut hole, (f.fw * 0.006).max(1.0));
    let mut gate = Plane::new(width, height);
    for i in 0..gate.data.len() {
        gate.data[i] = (open.data[i] as f64 * (1.0 - hole.data[i] as f64 * 1.6).max(0.0)) as f32;
    }
    gate
}

/// Skin-only regions are cut by the gate, so hair, eyes, brows and lips never enter them.
fn paint(width: usize, height: usize, polygons: &[Vec<Pt>], skin: &Plane, feather: f64) -> Plane {
    let mut plane = Plane::new(width, height);
    for polygon in polygons {
        fill_polygon(&mut plane, polygon, 1.0);
    }
    blur_plane(&mut plane, feather);
    for i in 0..plane.data.len() {
        plane.data[i] *= skin.data[i];
    }
    plane
}

/// skinRegions.ts buildRegions.
pub struct RegionPlanes {
    pub forehead: Plane,
    pub glabella: Plane,
    pub crow: Plane,
    pub smile: Plane,
    pub marionette: Plane,
    pub lips: Plane,
    pub iris: Plane,
    pub whites: Plane,
}

pub fn build_regions(face: &[[f64; 2]], open: &Plane, lip_gate: &Plane, width: usize, height: usize) -> RegionPlanes {
    let topo = topology();
    let f = frame_of(face, width, height);
    let skin = wrinkle_gate(face, open, &f, width, height);
    let feather = (face_width(face) * width as f64 * 0.02).max(1.0);
    let (smile, marionette) = fold_polygons(face, &f, width, height);
    let crow = vec![
        crow_polygon(face, &f, topo.eye_outer[0], topo.eye_inner[0], width, height),
        crow_polygon(face, &f, topo.eye_outer[1], topo.eye_inner[1], width, height),
    ];
    let (iris, whites) = eye_parts(face, &f, width, height);
    RegionPlanes {
        forehead: paint(width, height, &[forehead_polygon(face, &f, width, height)], &skin, feather),
        glabella: paint(width, height, &[glabella_polygon(face, &f, width, height)], &skin, feather),
        crow: paint(width, height, &crow, &skin, feather),
        smile: paint(width, height, &smile, &skin, feather),
        marionette: paint(width, height, &marionette, &skin, feather),
        lips: lip_plane(face, &f, lip_gate, width, height),
        iris,
        whites,
    }
}
