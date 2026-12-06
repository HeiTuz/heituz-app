//! Ordered rigid feature moves from face/rigidFeatures.ts, in aspect-corrected coordinates.

use super::contour::{landmark_table, yaw_scale, Point};
use super::mask::{probability, smooth};
use super::recipe::{key_index, Side};
use super::weights::{sample_weight, WeightGrid};
use super::FaceFrame;
use crate::js::{js_cos, js_hypot, js_max, js_min, js_round, js_sin, js_tanh};
use crate::tables::generated::{Value, RIGID_FEATURE_KEYS};

mod forehead;
mod pieces;
use forehead::forehead_piece;
use pieces::pieces_for;

pub const PORTED: bool = true;

type Polygon = Vec<Point>;

struct Geometry<'a> {
    points: &'a [Point],
    aspect: f64,
    fw: f64,
    down: Point,
    right: Point,
}

fn sub(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1]]
}

fn dot(a: Point, b: Point) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}

fn length(p: Point) -> f64 {
    js_hypot(p[0], p[1])
}

fn or_one(x: f64) -> f64 {
    if x == 0.0 || x.is_nan() {
        1.0
    } else {
        x
    }
}

fn unit_interval(x: f64) -> f64 {
    js_max(0.0, js_min(1.0, x))
}

fn shift(axis: Point, amount: f64) -> impl Fn(Point) -> Point {
    move |p| [p[0] + axis[0] * amount, p[1] + axis[1] * amount]
}

fn stretch(origin: Point, axis: Point, factor: f64) -> impl Fn(Point) -> Point {
    move |p| {
        let u = dot(sub(p, origin), axis);
        [p[0] + axis[0] * u * (factor - 1.0), p[1] + axis[1] * u * (factor - 1.0)]
    }
}

fn stretch_both(g: &Geometry<'_>, origin: Point, factor: f64) -> impl Fn(Point) -> Point + use<> {
    let horizontal = stretch(origin, g.right, factor);
    let vertical = stretch(origin, g.down, factor);
    move |p| horizontal(vertical(p))
}

fn turn(centre: Point, radians: f64) -> impl Fn(Point) -> Point {
    let (c, s) = (js_cos(radians), js_sin(radians));
    move |p| {
        let [x, y] = sub(p, centre);
        [centre[0] + x * c - y * s, centre[1] + x * s + y * c]
    }
}

fn centroid(poly: &[Point]) -> Point {
    let sum = poly.iter().fold([0.0, 0.0], |a, p| [a[0] + p[0], a[1] + p[1]]);
    [sum[0] / poly.len() as f64, sum[1] / poly.len() as f64]
}

impl Geometry<'_> {
    fn from_frame<'a>(frame: &'a FaceFrame<'_>) -> Geometry<'a> {
        let mut g = Geometry {
            points: frame.points,
            aspect: frame.detection.original_w as f64 / frame.detection.original_h as f64,
            fw: 0.0,
            down: [0.0; 2],
            right: [0.0; 2],
        };
        let [a, b] = frame.topo.width_ends.map(|i| g.at(i));
        g.fw = length(sub(b, a));
        let delta = sub(g.point("chin"), g.at(frame.topo.forehead_top));
        let norm = or_one(length(delta));
        g.down = [delta[0] / norm, delta[1] / norm];
        g.right = [g.down[1], -g.down[0]];
        g
    }

    fn at(&self, i: usize) -> Point {
        let [x, y] = self.points[i];
        [x * self.aspect, y]
    }

    fn point(&self, name: &str) -> Point {
        self.at(landmark_table(name).num() as usize)
    }

    fn pick(&self, indices: &Value) -> Polygon {
        indices.items().iter().map(|i| self.at(i.num() as usize)).collect()
    }

    fn ring(&self, name: &str) -> Polygon {
        self.pick(landmark_table(name))
    }

    fn pair(&self, name: &str) -> [Polygon; 2] {
        let items = landmark_table(name).items();
        [self.pick(&items[0]), self.pick(&items[1])]
    }
}

struct Piece {
    region: Polygon,
    falloff: f64,
    still: Vec<Polygon>,
    masked: bool,
    moved: Box<dyn Fn(Point) -> Point>,
}

impl Piece {
    fn new(region: Polygon, falloff: f64, still: Vec<Polygon>, moved: impl Fn(Point) -> Point + 'static) -> Self {
        Self {
            region,
            falloff,
            still,
            masked: false,
            moved: Box::new(moved),
        }
    }

    fn masked(mut self) -> Self {
        self.masked = true;
        self
    }
}

fn edges(poly: &[Point]) -> impl Iterator<Item = (Point, Point)> + '_ {
    poly.iter()
        .copied()
        .zip(poly.iter().copied().cycle().skip(poly.len().saturating_sub(1)))
}

fn distance_to(p: Point, poly: &[Point]) -> f64 {
    let inside = edges(poly).fold(false, |hit, (a, b)| {
        hit ^ ((a[1] > p[1]) != (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0])
    });
    if inside {
        return 0.0;
    }
    edges(poly).fold(f64::INFINITY, |best, (b, a)| {
        let edge = sub(b, a);
        let delta = sub(p, a);
        let t = unit_interval(dot(delta, edge) / or_one(dot(edge, edge)));
        js_min(best, length([delta[0] - edge[0] * t, delta[1] - edge[1] * t]))
    })
}

fn weight_grids(piece: &Piece, g: &Geometry<'_>, min_falloff: f64) -> Result<(WeightGrid, WeightGrid), crate::Error> {
    let falloff = js_max(piece.falloff, min_falloff);
    let reach = falloff * 1.05;
    let extent = |axis, start, combine: fn(f64, f64) -> f64| piece.region.iter().fold(start, |bound, p| combine(bound, p[axis]));
    let left = (extent(0, f64::INFINITY, js_min) - reach) / g.aspect;
    let right = (extent(0, f64::NEG_INFINITY, js_max) + reach) / g.aspect;
    let top = extent(1, f64::INFINITY, js_min) - reach;
    let bottom = extent(1, f64::NEG_INFINITY, js_max) + reach;
    let nx = 128;
    let rows = js_max(8.0, js_round(nx as f64 * (bottom - top) / ((right - left) * g.aspect)));
    let cells = super::weights::checked_grid_cells(nx, rows)?;
    let ny = cells / nx;
    let cw = (right - left) / nx as f64;
    let ch = (bottom - top) / ny as f64;
    let blank = || WeightGrid {
        left,
        top,
        cw,
        ch,
        nx,
        ny,
        w: vec![0.0; cells],
    };
    let (mut region, mut keep) = (blank(), blank());
    for j in 0..ny {
        for i in 0..nx {
            let p = [(left + (i as f64 + 0.5) * cw) * g.aspect, top + (j as f64 + 0.5) * ch];
            let weight = piece
                .still
                .iter()
                .fold(1.0, |weight, poly| weight * smooth(distance_to(p, poly) / (0.05 * g.fw)));
            region.w[j * nx + i] = smooth(1.0 - distance_to(p, &piece.region) / falloff) as f32;
            keep.w[j * nx + i] = weight as f32;
        }
    }
    Ok((region, keep))
}

pub fn apply(data: &mut [f32], frame: &FaceFrame<'_>) -> Result<(), crate::Error> {
    let g = Geometry::from_frame(frame);
    let corner_floor = 3.0 * js_max(g.aspect / frame.width as f64, 1.0 / frame.height as f64);
    for key in RIGID_FEATURE_KEYS.items().iter().map(Value::text) {
        let index = key_index(key);
        let values = [Side::Right, Side::Left].map(|side| frame.face.value(index, side));
        if values == [0.0; 2] {
            continue;
        }
        let floor = if matches!(key, "eyeInner" | "eyeOuter") {
            corner_floor
        } else {
            0.0
        };
        for piece in pieces_for(key, values, &g, frame) {
            let (grid, keep) = weight_grids(&piece, &g, floor)?;
            let right = grid.left + grid.nx as f64 * grid.cw;
            let bottom = grid.top + grid.ny as f64 * grid.ch;
            for cell in data.chunks_exact_mut(2) {
                let (x, y) = (cell[0] as f64, cell[1] as f64);
                let point = [x * g.aspect, y];
                let [dx, dy] = sub((piece.moved)(point), point);
                let dx = dx / g.aspect;
                let (sx, sy) = (x - dx, y - dy);
                if sx < grid.left || sy < grid.top || sx > right || sy > bottom {
                    continue;
                }
                let person = if piece.masked { sample_weight(frame.person, sx, sy) } else { 1.0 };
                let weight = sample_weight(&grid, sx, sy) * sample_weight(&keep, x, y) * person;
                if weight != 0.0 {
                    cell[0] = unit_interval(x - dx * weight) as f32;
                    cell[1] = unit_interval(y - dy * weight) as f32;
                }
            }
        }
    }
    Ok(())
}
