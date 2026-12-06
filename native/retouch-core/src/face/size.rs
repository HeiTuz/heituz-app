//! F4, the face size mesh: `applyFaceSizeWarp` (face/faceSizeMesh.ts), drawn for `faceSizeVersion` 2 and later. A core ring one and a
//! third times the detected oval moves affinely about the anchor, an outer ring twice the oval stays fixed, and the triangles between them
//! are looked up in 16 x 16 bins. All of it is f64 (the mesh lives in `Number`s); only the map and the person grid are f32.

use crate::face::fold_guard::relax_folds;
use crate::face::mask::smooth;
use crate::face::recipe::{key_index, Side};
use crate::face::topology::Topology;
use crate::face::weights::{build_person_weights, sample_weight, WeightGrid};
use crate::face::FaceFrame;
use crate::js::{js_hypot, js_max, js_min};
use crate::tables::generated::{FACE_SIZE_CORE_RATIO, FACE_SIZE_FEATHER, FACE_SIZE_OUTER_RATIO};

pub const PORTED: bool = true;

const BIN_COUNT: usize = 16;

#[derive(Clone, Copy, Debug)]
struct Point {
    x: f64,
    y: f64,
}

#[derive(Clone, Copy, Debug)]
struct Bounds {
    left: f64,
    right: f64,
    top: f64,
    bottom: f64,
}

type Triangle = [Point; 3];

struct MeshTriangle {
    dst: Triangle,
    src: Triangle,
    area: f64,
    bounds: Bounds,
}

struct Mesh {
    triangles: Vec<MeshTriangle>,
    bounds: Bounds,
    /// Per bin, the indexes into `triangles` in triangle order (the first match wins).
    bins: Vec<Vec<usize>>,
    protected_faces: Vec<Bounds>,
}

/// `faceSizeScale`: REA HeadNarrow degree remap.
fn face_size_scale(value: f64, anchor_y: f64) -> f64 {
    1.0 + js_max(-100.0, js_min(100.0, value)) * 0.001 * js_max(0.0, js_min(1.0, 0.8 + 0.5 * anchor_y))
}

/// `bounds`: `Math.min(...)` and `Math.max(...)` over the points.
fn bounds(points: &[Point]) -> Bounds {
    let fold = |pick: fn(f64, f64) -> f64, start: f64, value: fn(&Point) -> f64| points.iter().fold(start, |acc, point| pick(acc, value(point)));
    Bounds {
        left: fold(js_min, f64::INFINITY, |p| p.x),
        right: fold(js_max, f64::NEG_INFINITY, |p| p.x),
        top: fold(js_min, f64::INFINITY, |p| p.y),
        bottom: fold(js_max, f64::NEG_INFINITY, |p| p.y),
    }
}

fn area([a, b, c]: &Triangle) -> f64 {
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}

fn bin(value: f64, start: f64, end: f64) -> usize {
    // a NaN here (a degenerate box) reads bin 0; JavaScript would index `undefined`
    js_max(0.0, js_min((BIN_COUNT - 1) as f64, ((value - start) / (end - start) * BIN_COUNT as f64).floor())) as usize
}

fn index_triangles(triangles: &[MeshTriangle], bounds: &Bounds) -> Vec<Vec<usize>> {
    let mut bins = vec![Vec::new(); BIN_COUNT * BIN_COUNT];
    for (n, triangle) in triangles.iter().enumerate() {
        let b = &triangle.bounds;
        let (lo_x, hi_x) = (bin(b.left, bounds.left, bounds.right), bin(b.right, bounds.left, bounds.right));
        let (lo_y, hi_y) = (bin(b.top, bounds.top, bounds.bottom), bin(b.bottom, bounds.top, bounds.bottom));
        for y in lo_y..=hi_y {
            for x in lo_x..=hi_x {
                bins[y * BIN_COUNT + x].push(n);
            }
        }
    }
    bins
}

fn grow(point: Point, origin: Point, factor: f64) -> Point {
    Point { x: origin.x + (point.x - origin.x) * factor, y: origin.y + (point.y - origin.y) * factor }
}

/// `faceSizeAnchor` (version 2: the middle of landmarks 10 and 151, both on the upper forehead) or landmark 8 (version 3).
fn anchor_of(points: &[[f64; 2]], topo: &Topology, version: u8) -> Point {
    if version == 3 {
        let alt = points[topo.face_size_anchor_alt];
        return Point { x: alt[0], y: alt[1] };
    }
    let (a, b) = (points[topo.forehead_top], points[topo.forehead_mid]);
    Point { x: (a[0] + b[0]) / 2.0, y: (a[1] + b[1]) / 2.0 }
}

/// `buildFaceSizeMesh`: `None` for a value of 0, a landmark that is not finite, or a ring that does not give three usable triangles per edge.
fn build_mesh(points: &[[f64; 2]], value: f64, version: u8, topo: &Topology) -> Option<Mesh> {
    let anchor = anchor_of(points, topo, version);
    if value == 0.0 {
        return None;
    }
    let mut ring = Vec::with_capacity(topo.face_oval.len());
    for &index in &topo.face_oval {
        let [x, y] = points[index];
        if !x.is_finite() || !y.is_finite() {
            return None;
        }
        ring.push(Point { x, y });
    }
    let scale = face_size_scale(value, anchor.y);
    let ring_box = bounds(&ring);
    let centre = Point { x: (ring_box.left + ring_box.right) / 2.0, y: (ring_box.top + ring_box.bottom) / 2.0 };
    let (core_ratio, outer_ratio) = (FACE_SIZE_CORE_RATIO.num(), FACE_SIZE_OUTER_RATIO.num());
    let core: Vec<Point> = ring.iter().map(|&p| grow(p, centre, core_ratio)).collect();
    let moved: Vec<Point> = core.iter().map(|&p| grow(p, anchor, scale)).collect();
    let outer: Vec<Point> = ring.iter().map(|&p| grow(p, centre, outer_ratio)).collect();
    let moved_centre = grow(centre, anchor, scale);
    let mut triangles = Vec::new();
    let mut add = |dst: Triangle, src: Triangle| {
        let determinant = area(&dst);
        if determinant.abs() > 1e-12 && determinant * area(&src) > 0.0 {
            triangles.push(MeshTriangle { dst, src, area: determinant, bounds: bounds(&dst) });
        }
    };
    for i in 0..ring.len() {
        let j = (i + 1) % ring.len();
        add([moved_centre, moved[i], moved[j]], [centre, core[i], core[j]]);
        add([moved[i], outer[i], outer[j]], [core[i], outer[i], outer[j]]);
        add([moved[i], outer[j], moved[j]], [core[i], outer[j], core[j]]);
    }
    if triangles.len() != ring.len() * 3 {
        return None;
    }
    let mesh_box = bounds(&outer);
    Some(Mesh { bins: index_triangles(&triangles, &mesh_box), triangles, bounds: mesh_box, protected_faces: Vec::new() })
}

/// `protection`: the weight that keeps the mesh off the image edge and away from the other faces' boxes.
fn protection(mesh: &Mesh, x: f64, y: f64) -> f64 {
    let mut weight = smooth(js_min(js_min(js_min(x, y), 1.0 - x), 1.0 - y) / 0.08);
    for face in &mesh.protected_faces {
        let dx = js_max(js_max(face.left - x, 0.0), x - face.right);
        let dy = js_max(js_max(face.top - y, 0.0), y - face.bottom);
        let feather = js_max(face.right - face.left, face.bottom - face.top) * 0.3;
        weight *= smooth(js_hypot(dx, dy) / js_max(1e-6, feather));
    }
    weight
}

/// `faceSizeMeshSource`: the source position of an output point, from the first triangle of its bin that holds it.
fn mesh_source(mesh: &Mesh, x: f64, y: f64) -> [f64; 2] {
    let b = &mesh.bounds;
    if x < b.left || x > b.right || y < b.top || y > b.bottom {
        return [x, y];
    }
    let weight = protection(mesh, x, y);
    if weight == 0.0 {
        return [x, y];
    }
    for &n in &mesh.bins[bin(y, b.top, b.bottom) * BIN_COUNT + bin(x, b.left, b.right)] {
        let triangle = &mesh.triangles[n];
        let [a, b, c] = triangle.dst;
        let w0 = ((b.x - x) * (c.y - y) - (b.y - y) * (c.x - x)) / triangle.area;
        let w1 = ((c.x - x) * (a.y - y) - (c.y - y) * (a.x - x)) / triangle.area;
        let w2 = 1.0 - w0 - w1;
        if js_min(js_min(w0, w1), w2) < -1e-9 {
            continue;
        }
        let [sa, sb, sc] = triangle.src;
        let sx = w0 * sa.x + w1 * sb.x + w2 * sc.x;
        let sy = w0 * sa.y + w1 * sb.y + w2 * sc.y;
        return [x + (sx - x) * weight, y + (sy - y) * weight];
    }
    [x, y]
}

/// `faceSizeMeshForFace`: the mesh of the selected face; every other face's oval box is protected from it.
fn mesh_for_face(faces: &[Vec<[f64; 2]>], value: f64, selected: usize, version: u8, topo: &Topology) -> Option<Mesh> {
    let mut mesh = build_mesh(faces.get(selected)?, value, version, topo)?;
    for other in faces.iter().enumerate().filter(|(index, _)| *index != selected).map(|(_, other)| other) {
        let oval: Vec<Point> = topo.face_oval.iter().filter_map(|&key| other.get(key)).map(|p| Point { x: p[0], y: p[1] }).collect();
        if oval.len() == topo.face_oval.len() {
            mesh.protected_faces.push(bounds(&oval));
        }
    }
    Some(mesh)
}

/// `applyFaceSizeMesh`: moves every cell of the map by its mesh source, weighted by the person grid (1 without one).
fn apply_mesh(data: &mut [f32], mesh: &Mesh, person: Option<&WeightGrid>) {
    for cell in data.chunks_exact_mut(2) {
        let (x, y) = (cell[0] as f64, cell[1] as f64);
        let weight = person.map_or(1.0, |grid| sample_weight(grid, x, y));
        if weight == 0.0 {
            continue;
        }
        let [sx, sy] = mesh_source(mesh, x, y);
        cell[0] = js_max(0.0, js_min(1.0, x + (sx - x) * weight)) as f32;
        cell[1] = js_max(0.0, js_min(1.0, y + (sy - y) * weight)) as f32;
    }
}

/// `applyFaceSizeWarp`: the face size mesh over the map as it is (body displacement included), then its own fold relaxation, whose gain
/// the caller never sees (the face's last relaxation, after all stages, is the one that is reported).
pub fn apply(data: &mut [f32], frame: &FaceFrame<'_>) -> Result<(), crate::Error> {
    let version = if frame.face.face_size_version == Some(3.0) { 3 } else { 2 };
    let value = frame.face.value(key_index("faceSize"), Side::Left);
    let Some(mesh) = mesh_for_face(&frame.detection.faces, value, frame.face.selected as usize, version, frame.topo) else { return Ok(()) };
    let b = mesh.bounds;
    let person = build_person_weights(&frame.mask, [b.left, b.right, b.top, b.bottom], FACE_SIZE_FEATHER.num())?;
    let before = data.to_vec();
    apply_mesh(data, &mesh, Some(&person));
    relax_folds(data, &before, frame.width, frame.height);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A 478-point face whose oval is a circle of radius 0.2 about (0.5, 0.5); the other points sit at the centre.
    fn round_face(frame: [f64; 2]) -> Vec<[f64; 2]> {
        let topo = Topology::mediapipe_478();
        let mut points = vec![frame; 478];
        for (n, &index) in topo.face_oval.iter().enumerate() {
            let angle = n as f64 / 36.0 * std::f64::consts::TAU;
            points[index] = [frame[0] + 0.2 * crate::fdlibm::cos(angle), frame[1] + 0.2 * crate::fdlibm::sin(angle)];
        }
        points[10] = [frame[0], frame[1] - 0.2];
        points[151] = [frame[0], frame[1] - 0.18];
        points
    }

    /// `faceSizeScale`: a value of 100 at the anchor y of 0.3 is 0.001 * 100 * clamp(0.8 + 0.15); out-of-range values clamp.
    #[test]
    fn the_scale_follows_the_value_and_the_anchor_height() {
        assert_eq!(face_size_scale(100.0, 0.3), 1.0 + 100.0 * 0.001 * (0.8 + 0.5 * 0.3));
        assert_eq!(face_size_scale(500.0, 0.3), face_size_scale(100.0, 0.3));
        assert_eq!(face_size_scale(-250.0, 0.3), face_size_scale(-100.0, 0.3));
        assert_eq!(face_size_scale(50.0, 9.0), 1.0 + 50.0 * 0.001 * 1.0);
        assert_eq!(face_size_scale(50.0, -9.0), 1.0 + 50.0 * 0.001 * 0.0);
    }

    #[test]
    fn a_zero_value_or_a_broken_oval_makes_no_mesh() {
        let topo = Topology::mediapipe_478();
        let face = round_face([0.5, 0.5]);
        assert!(build_mesh(&face, 0.0, 2, topo).is_none());
        assert_eq!(build_mesh(&face, 40.0, 2, topo).map(|mesh| mesh.triangles.len()), Some(36 * 3));
        let mut broken = face.clone();
        broken[topo.face_oval[3]][0] = f64::NAN;
        assert!(build_mesh(&broken, 40.0, 2, topo).is_none());
        // landmark 8 is the version 3 anchor: moving it changes the mesh, moving 151 does not
        let (mut moved, mut forehead) = (face.clone(), face.clone());
        moved[8] = [0.5, 0.9];
        forehead[151] = [0.5, 0.1];
        let source = |points: &[[f64; 2]], version: u8| mesh_source(&build_mesh(points, 80.0, version, topo).unwrap(), 0.5, 0.35);
        assert_ne!(source(&face, 3), source(&moved, 3));
        assert_eq!(source(&face, 3), source(&forehead, 3));
        assert_ne!(source(&face, 2), source(&forehead, 2));
    }

    /// The mesh pulls the content inside the core ring towards the anchor when the value is positive; outside the outer ring nothing moves.
    #[test]
    fn the_mesh_moves_the_core_and_leaves_the_outside_alone() {
        let topo = Topology::mediapipe_478();
        let mesh = build_mesh(&round_face([0.5, 0.5]), 100.0, 2, topo).unwrap();
        let [x, y] = mesh_source(&mesh, 0.5, 0.6);
        assert_eq!(x, 0.5);
        assert_ne!(y, 0.6);
        assert_eq!(mesh_source(&mesh, 0.95, 0.5), [0.95, 0.5]);
        assert_eq!(mesh_source(&mesh, 0.5, 0.05), [0.5, 0.05]);
    }

    #[test]
    fn the_annulus_triangle_maps_to_the_matching_core_and_outer_vertices() {
        let topo = Topology::mediapipe_478();
        let mut face = round_face([0.5, 0.5]);
        face[topo.face_oval[0]] = [0.7, 0.5];
        let mesh = build_mesh(&face, 100.0, 3, topo).unwrap();
        let [a, b, c] = mesh.triangles[2].dst;
        let [sx, sy] = mesh_source(&mesh, (a.x + b.x + c.x) / 3.0, (a.y + b.y + c.y) / 3.0);
        let centre = Point { x: 0.5, y: 0.5 };
        let [first, second] = [topo.face_oval[0], topo.face_oval[1]].map(|index| {
            let [x, y] = face[index];
            Point { x, y }
        });
        let core_first = grow(first, centre, FACE_SIZE_CORE_RATIO.num());
        let core_second = grow(second, centre, FACE_SIZE_CORE_RATIO.num());
        let outer_second = grow(second, centre, FACE_SIZE_OUTER_RATIO.num());
        assert!((sx - (core_first.x + outer_second.x + core_second.x) / 3.0).abs() < 1e-12);
        assert!((sy - (core_first.y + outer_second.y + core_second.y) / 3.0).abs() < 1e-12);
    }

    #[test]
    fn a_triangle_at_the_area_limit_invalidates_the_mesh() {
        let mut topo = Topology::mediapipe_478().clone();
        topo.face_oval = vec![0, 1, 2, 3];
        let mut face = vec![[0.0; 2]; 478];
        let x = 1.0 / 1024.0;
        // The four inner-to-outer triangles have determinant magnitude exactly 1e-12.
        let y = 5.626373626373627e-10;
        face[..4].copy_from_slice(&[[x, y], [-x, y], [-x, -y], [x, -y]]);
        // A nonzero value that rounds the scale to 1.
        assert!(build_mesh(&face, f64::EPSILON, 3, &topo).is_none());
        for point in &mut face[..4] {
            point[1] *= 2.0;
        }
        assert!(build_mesh(&face, f64::EPSILON, 3, &topo).is_some());
    }

    #[test]
    fn a_reversed_triangle_invalidates_the_mesh() {
        let topo = Topology::mediapipe_478();
        let mut face = round_face([0.5, 0.5]);
        face[topo.face_size_anchor_alt] = [10.0, 0.5];
        assert!(build_mesh(&face, 100.0, 3, topo).is_none());
    }

    #[test]
    fn the_barycentric_tolerance_includes_its_exact_boundary() {
        // At (0.25, 0.5), the first barycentric weight is 0.25 / -250_000_000.
        let dst = [Point { x: 250_000_000.5, y: 0.5 }, Point { x: 0.5, y: 0.0 }, Point { x: 0.5, y: 1.0 }];
        let src = [Point { x: 0.75, y: 0.5 }; 3];
        let bounds = Bounds { left: 0.0, right: 1.0, top: 0.0, bottom: 1.0 };
        let triangles = vec![MeshTriangle { dst, src, area: area(&dst), bounds }];
        let mesh = Mesh { bins: index_triangles(&triangles, &bounds), triangles, bounds, protected_faces: vec![] };
        assert_eq!(mesh_source(&mesh, 0.25, 0.5), [0.75, 0.5]);
        assert_eq!(mesh_source(&mesh, 0.125, 0.5), [0.125, 0.5]);
    }

    /// Another face's oval box keeps the mesh off it: a face sitting on the mesh's core ring sees no move at its own centre.
    #[test]
    fn the_other_faces_are_protected() {
        let topo = Topology::mediapipe_478();
        let faces = vec![round_face([0.5, 0.5]), round_face([0.5, 0.7])];
        let mesh = mesh_for_face(&faces, 100.0, 0, 2, topo).unwrap();
        assert_eq!(mesh.protected_faces.len(), 1);
        assert_eq!(mesh_source(&mesh, 0.5, 0.7), [0.5, 0.7]);
        let alone = mesh_for_face(&faces[..1], 100.0, 0, 2, topo).unwrap();
        assert_ne!(mesh_source(&alone, 0.5, 0.7), [0.5, 0.7]);
        assert!(mesh_for_face(&faces, 100.0, 2, 2, topo).is_none());
    }
}
