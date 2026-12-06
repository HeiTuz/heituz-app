use super::*;

fn exposure(ring: &[Point], brow: Point, aspect: f64, frame: &FaceFrame<'_>) -> f64 {
    let crop = frame.detection.face_crop(frame.face.selected);
    let mask = crop.map_or(frame.mask, |c| c.masks);
    let mut hair = 0.0;
    let mut samples = 0.0;
    for p in ring {
        for t in [0.25, 0.5, 0.75] {
            let x = (p[0] * (1.0 - t) + brow[0] * t) / aspect;
            let y = p[1] * (1.0 - t) + brow[1] * t;
            let [sx, sy] = crop.map_or([x, y], |c| {
                [(x - c.left as f64) / c.width as f64, (y - c.top as f64) / c.height as f64]
            });
            if sx < 0.0 || sx > 1.0 || sy < 0.0 || sy > 1.0 {
                continue;
            }
            hair += probability(&mask, 1, sx, sy);
            samples += 1.0;
        }
    }
    1.0 - 0.85 * smooth(hair / or_one(samples))
}

fn forehead_value(lateral: f64, values: [f64; 2]) -> f64 {
    if lateral < 0.0 { values[0] } else { values[1] }
}

#[test]
fn forehead_centre_uses_person_left() {
    for lateral in [-0.0, 0.0, f64::EPSILON] {
        assert_eq!(forehead_value(lateral, [75.0, -25.0]), -25.0);
    }
    assert_eq!(forehead_value(-f64::EPSILON, [75.0, -25.0]), 75.0);
}

fn upper_ring(g: &Geometry<'_>, frame: &FaceFrame<'_>, brow: Point) -> (Polygon, f64) {
    let (fw, down, right) = (g.fw, g.down, g.right);
    let top = g.at(frame.topo.forehead_top);
    let eyes = g.pair("eyeRing").map(|ring| centroid(&ring));
    let eye_distance = length(sub(eyes[1], eyes[0]));
    let brow_to_chin = length(sub(g.point("chin"), brow));
    let detected = dot(sub(brow, top), down);
    let height = js_max(
        detected + eye_distance * 0.16 + brow_to_chin * 0.04,
        eye_distance * 0.65 + brow_to_chin * 0.18,
    );
    let lift = height - detected;
    let mut ring = g.ring("foreheadTopEdge");
    for p in &mut ring {
        let lateral = dot(sub(*p, top), right).abs();
        *p = shift(down, -lift * (0.4 + 0.6 * smooth(1.0 - lateral / (fw * 0.5))))(*p);
    }
    (ring, height)
}

pub(super) fn forehead_piece(key: &str, g: &Geometry<'_>, frame: &FaceFrame<'_>, fixed: Vec<Polygon>, values: [f64; 2]) -> Piece {
    let (fw, down, right) = (g.fw, g.down, g.right);
    let brow_row = g.ring("browUpperRow");
    let brow = centroid(&brow_row);
    let (mut ring, height) = upper_ring(g, frame, brow);
    let exposure = exposure(&ring, brow, g.aspect, frame);
    let yaw = yaw_scale(frame);
    let blend = js_min(1.0, yaw.share.abs() / 0.1);
    let bridge = g.point("noseBridgeTop");
    let origin = [brow[0] + (bridge[0] - brow[0]) * blend, brow[1] + (bridge[1] - brow[1]) * blend];
    let edges = [ring[6], ring[0]].map(|p| dot(sub(p, origin), right).abs());
    ring.extend(brow_row.into_iter().map(shift(down, -0.035 * fw)));
    let is_width = key == "foreheadWidth";
    let vertical_gain = if key == "hairline" { 0.035 } else { 0.05 };
    let image_height = frame.detection.original_h as f64;
    Piece::new(ring, 0.22 * fw, fixed, move |p| {
        let lateral = dot(sub(p, origin), right);
        let side_value = forehead_value(lateral, values);
        let amount = side_value / 100.0
            * exposure
            * if is_width {
                yaw.at([p[0] * image_height, p[1] * image_height])
            } else {
                1.0
            };
        let depth = dot(sub(brow, p), down);
        let top = if is_width { height / 2.0 } else { height };
        let band = smooth(depth / top) * (1.0 - smooth((depth - top) / (0.2 * fw)));
        if is_width {
            let side = lateral.abs();
            let edge = edges[usize::from(lateral > 0.0)];
            let bump = smooth(side / edge) * (1.0 - smooth((side - edge) / (0.15 * fw)));
            let sign = if lateral == 0.0 || lateral.is_nan() {
                lateral
            } else {
                lateral.signum()
            };
            shift(right, sign * 0.025 * fw * amount * band * bump)(p)
        } else {
            shift(down, -vertical_gain * fw * amount * band)(p)
        }
    })
    .masked()
}
