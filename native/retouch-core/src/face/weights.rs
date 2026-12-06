//! The person support grids of face/weights.ts that more than one stage shares: `buildPersonWeights` (face size, head zoom), `buildMotionWeights`
//! (contour rule, blobs, rigid features), `sampleWeight` and the box filter they smooth with. The handle weights (`buildWeights` and the fold
//! limiting) belong to the handle lane. A grid's `w` is a `Float32Array` there: every store here is `as f32`, every read `as f64`.

use crate::detection::Segmentation;
use crate::face::handle::{compose_handles, MaskKind, Handle};
use crate::face::mask::{face_mask_weight, smooth, BilinearSample};
use crate::js::{js_hypot, js_max, js_min, js_round};
use crate::Error;

pub const MAX_GRID_CELLS: usize = 1 << 20;

pub(crate) fn checked_grid_cells(nx: usize, ny: f64) -> Result<usize, Error> {
    if nx == 0 || ny < 1.0 || ny.fract() != 0.0 || ny > (MAX_GRID_CELLS / nx) as f64 {
        return Err(Error::GridLimit);
    }
    Ok(nx * ny as usize)
}

/// Cells across the person grid.
const GRID: usize = 128;
const EDGE_FADE: f64 = 0.08;
/// Narrow enough that background beside the hair stays straight.
const HEAD_FEATHER: f64 = 0.015;

/// Weight grid cells across a box; `w` is `nx * ny` f32, row by row.
#[derive(Debug, Clone, PartialEq)]
pub struct WeightGrid {
    pub left: f64,
    pub top: f64,
    pub cw: f64,
    pub ch: f64,
    pub nx: usize,
    pub ny: usize,
    pub w: Vec<f32>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Min,
    Max,
    Mean,
}

/// `Math.max(0, Math.min(len - 1, j))` on integers.
fn clamp_to(len: usize, j: isize) -> usize {
    j.clamp(0, len as isize - 1) as usize
}

/// `passAlong`: one box-filter pass along rows (`vertical` false) or columns, radius `r` cells, borders clamped. The running mean keeps
/// its running sum (add the entering cell, subtract the leaving one), so the rounding follows the same order as the TypeScript.
fn pass_along_into(src: &[f32], out: &mut [f32], nx: usize, ny: usize, r: isize, vertical: bool, mode: Mode) {
    assert_eq!(src.len(), nx * ny);
    assert_eq!(out.len(), nx * ny);
    let (len, lines) = if vertical { (ny, nx) } else { (nx, ny) };
    let at = |line: usize, k: usize| (if vertical { src[k * nx + line] } else { src[line * nx + k] }) as f64;
    let put = |line: usize, k: usize| if vertical { k * nx + line } else { line * nx + k };
    for line in 0..lines {
        if mode == Mode::Mean {
            let mut sum = 0.0f64;
            for j in -r..=r {
                sum += at(line, clamp_to(len, j));
            }
            for k in 0..len {
                out[put(line, k)] = js_max(0.0, js_min(1.0, sum / (2 * r + 1) as f64)) as f32;
                sum -= at(line, clamp_to(len, k as isize - r));
                sum += at(line, clamp_to(len, k as isize + r + 1));
            }
            continue;
        }
        for k in 0..len {
            let mut acc = if mode == Mode::Min { f64::INFINITY } else { 0.0 };
            for j in k as isize - r..=k as isize + r {
                let v = at(line, clamp_to(len, j));
                acc = if mode == Mode::Min { js_min(acc, v) } else { js_max(acc, v) };
            }
            out[put(line, k)] = acc as f32;
        }
    }
}

#[cfg(test)]
fn pass_along(src: &[f32], nx: usize, ny: usize, r: isize, vertical: bool, mode: Mode) -> Vec<f32> {
    let mut out = vec![0.0f32; src.len()];
    pass_along_into(src, &mut out, nx, ny, r, vertical, mode);
    out
}

fn filter2d_into(src: &[f32], dst: &mut [f32], scratch: &mut [f32], nx: usize, ny: usize, rx: isize, ry: isize, mode: Mode) {
    pass_along_into(src, scratch, nx, ny, rx, false, mode);
    pass_along_into(scratch, dst, nx, ny, ry, true, mode);
}

fn filter2d_in_place(buf: &mut [f32], scratch: &mut [f32], nx: usize, ny: usize, rx: isize, ry: isize, mode: Mode) {
    pass_along_into(buf, scratch, nx, ny, rx, false, mode);
    pass_along_into(scratch, buf, nx, ny, ry, true, mode);
}

/// `filter2d`: along the rows with `rx`, then along the columns with `ry`.
pub fn filter2d(w: &[f32], nx: usize, ny: usize, rx: isize, ry: isize, mode: Mode) -> Vec<f32> {
    let mut scratch = vec![0.0f32; w.len()];
    let mut out = vec![0.0f32; w.len()];
    filter2d_into(w, &mut out, &mut scratch, nx, ny, rx, ry, mode);
    out
}

/// `Math.max(1, Math.round(cells * feather))` as a filter radius.
fn feather_radius(cells: usize, feather: f64) -> isize {
    js_max(1.0, js_round(cells as f64 * feather)) as isize
}

/// The person classes (hair, body skin, face skin, clothes) summed, as a grid value: `smooth((sum - 0.05) / 0.9)`.
fn person_cell(mask: &Segmentation, x: f64, y: f64) -> f32 {
    let sample = BilinearSample::new(mask, x, y);
    let person = [1, 2, 3, 4].iter().fold(0.0, |sum, &kind| sum + sample.read(mask.plane(kind)));
    smooth((person - 0.05) / 0.9) as f32
}

/// `fadeAtImageEdges`: a wide resize must not read past the photo, so the weight falls to 0 over `EDGE_FADE` of the image edge.
fn fade_at_image_edges(grid: &mut WeightGrid) {
    for j in 0..grid.ny {
        for i in 0..grid.nx {
            let x = grid.left + (i as f64 + 0.5) * grid.cw;
            let y = grid.top + (j as f64 + 0.5) * grid.ch;
            let edge = js_min(js_min(js_min(x, y), 1.0 - x), 1.0 - y);
            let cell = &mut grid.w[j * grid.nx + i];
            *cell = (*cell as f64 * smooth(edge / EDGE_FADE)) as f32;
        }
    }
}

fn rows_for(nx: usize, height: f64, width: f64) -> f64 {
    js_max(8.0, js_round(nx as f64 * height / width))
}

/// `buildPersonWeights`: compact, soft person support over `box` (left, right, top, bottom). The feather depends on head size, not
/// slider travel; the person classes are summed so the hair/skin boundary leaves no seam.
pub fn build_person_weights(mask: &Segmentation, bounds: [f64; 4], feather: f64) -> Result<WeightGrid, Error> {
    let [left, right, top, bottom] = bounds;
    let nx = GRID;
    let cells = checked_grid_cells(nx, rows_for(nx, bottom - top, right - left))?;
    let ny = cells / nx;
    let mut grid = WeightGrid { left, top, cw: (right - left) / nx as f64, ch: (bottom - top) / ny as f64, nx, ny, w: vec![0.0; cells] };
    for j in 0..ny {
        for i in 0..nx {
            let x = left + (i as f64 + 0.5) * grid.cw;
            let y = top + (j as f64 + 0.5) * grid.ch;
            grid.w[j * nx + i] = person_cell(mask, x, y);
        }
    }
    let (rx, ry) = (feather_radius(nx, feather), feather_radius(ny, feather));
    let mut scratch = vec![0.0f32; cells];
    filter2d_in_place(&mut grid.w, &mut scratch, nx, ny, rx, ry, Mode::Mean);
    filter2d_in_place(&mut grid.w, &mut scratch, nx, ny, rx, ry, Mode::Mean);
    fade_at_image_edges(&mut grid);
    Ok(grid)
}

/// `insidePolygon`: even-odd crossing count of a ray towards +x.
fn inside_polygon(poly: &[[f64; 2]], x: f64, y: f64) -> bool {
    let mut inside = false;
    let mut b = poly.len().wrapping_sub(1);
    for a in 0..poly.len() {
        let (pa, pb) = (poly[a], poly[b]);
        if (pa[1] > y) != (pb[1] > y) && x < (pb[0] - pa[0]) * (y - pa[1]) / (pb[1] - pa[1]) + pa[0] {
            inside = !inside;
        }
        b = a;
    }
    inside
}

/// `buildMotionWeights`: person support for the keys that are not handles. Background beyond `reach` (fractions of the image) of the
/// person gets no move, and a visible hand over the face (inside the `oval` or within `hand_reach` of a visible `hands` joint) drops it.
pub fn build_motion_weights(mask: &Segmentation, reach: [f64; 2], oval: &[[f64; 2]], hands: &[[f64; 2]], hand_reach: [f64; 2]) -> WeightGrid {
    let (nx, ny) = (GRID, GRID);
    let mut grid = WeightGrid { left: 0.0, top: 0.0, cw: 1.0 / nx as f64, ch: 1.0 / ny as f64, nx, ny, w: vec![0.0; nx * ny] };
    for j in 0..ny {
        for i in 0..nx {
            let x = (i as f64 + 0.5) * grid.cw;
            let y = (j as f64 + 0.5) * grid.ch;
            grid.w[j * nx + i] = person_cell(mask, x, y);
        }
    }
    let (rx, ry) = (feather_radius(nx, HEAD_FEATHER), feather_radius(ny, HEAD_FEATHER));
    let dx = js_max(rx as f64, (reach[0] / grid.cw).ceil()) as isize;
    let dy = js_max(ry as f64, (reach[1] / grid.ch).ceil()) as isize;
    let mut scratch = vec![0.0f32; nx * ny];
    filter2d_in_place(&mut grid.w, &mut scratch, nx, ny, rx, ry, Mode::Mean);
    filter2d_in_place(&mut grid.w, &mut scratch, nx, ny, dx, dy, Mode::Max);
    filter2d_in_place(&mut grid.w, &mut scratch, nx, ny, dx, dy, Mode::Mean);
    let mut hand = vec![0.0f32; nx * ny];
    for j in 0..ny {
        for i in 0..nx {
            let x = (i as f64 + 0.5) * grid.cw;
            let y = (j as f64 + 0.5) * grid.ch;
            let near = if inside_polygon(oval, x, y) { 1.0 } else { near_hand(hands, hand_reach, x, y) };
            if near > 0.0 {
                let sample = BilinearSample::new(mask, x, y);
                hand[j * nx + i] = (near * smooth((sample.read(mask.plane(2)) - sample.read(mask.plane(3)) - 0.1) / 0.4)) as f32;
            }
        }
    }
    filter2d_in_place(&mut hand, &mut scratch, nx, ny, rx, ry, Mode::Mean);
    filter2d_in_place(&mut hand, &mut scratch, nx, ny, rx, ry, Mode::Mean);
    for (cell, blur) in grid.w.iter_mut().zip(&hand) {
        *cell = (*cell as f64 * (1.0 - *blur as f64)) as f32;
    }
    grid
}

/// `Math.max(0, ...hands.map((h) => 1 - smooth((Math.hypot((x - h.x) / reach.x, (y - h.y) / reach.y) - 1) / 0.5)))`.
fn near_hand(hands: &[[f64; 2]], reach: [f64; 2], x: f64, y: f64) -> f64 {
    hands.iter().fold(0.0, |best, hand| js_max(best, 1.0 - smooth((js_hypot((x - hand[0]) / reach[0], (y - hand[1]) / reach[1]) - 1.0) / 0.5)))
}

/// `sampleWeight`: bilinear sample of the grid at the normalized point (x, y), clamped to the edge cells.
pub fn sample_weight(grid: &WeightGrid, x: f64, y: f64) -> f64 {
    let fx = js_max(0.0, js_min((grid.nx - 1) as f64, (x - grid.left) / grid.cw - 0.5));
    let fy = js_max(0.0, js_min((grid.ny - 1) as f64, (y - grid.top) / grid.ch - 0.5));
    let (x0, y0) = (fx.floor() as usize, fy.floor() as usize);
    let (x1, y1) = ((grid.nx - 1).min(x0 + 1), (grid.ny - 1).min(y0 + 1));
    let row = |yy: usize| grid.w[yy * grid.nx + x0] as f64 * (1.0 - (fx - x0 as f64)) + grid.w[yy * grid.nx + x1] as f64 * (fx - x0 as f64);
    row(y0) * (1.0 - (fy - y0 as f64)) + row(y1) * (fy - y0 as f64)
}

const SOFTEN: f64 = 0.35;
const GAIN_FLOOR: f64 = 0.4;
const MIN_JACOBIAN: f64 = 0.3;

pub fn build_handle_weights<'a>(mask: &Segmentation, handles: &[Handle<'a>], [left, right, top, bottom]: [f64; 4]) -> Result<(WeightGrid, Vec<Handle<'a>>), Error> {
    let kind = handles[0].mask_kind;
    if kind == Some(MaskKind::Head) && handles[0].group == Some("headZoom") {
        let mut grid = build_person_weights(mask, [left, right, top, bottom], HEAD_FEATHER)?;
        let tamed = tame_handles(&grid, handles);
        limit_folds(&mut grid, &tamed);
        return Ok((grid, tamed));
    }
    let nx = if handles.iter().any(|handle| handle.skin_mask.is_some()) { GRID * 2 } else { GRID };
    let cells = checked_grid_cells(nx, rows_for(nx, bottom - top, right - left))?;
    let ny = cells / nx;
    let mut grid = WeightGrid {
        left, top, cw: (right - left) / nx as f64, ch: (bottom - top) / ny as f64,
        nx, ny, w: vec![0.0; cells],
    };
    for j in 0..ny {
        for i in 0..nx {
            let [x, y] = cell_centre(&grid, i, j);
            grid.w[j * nx + i] = if kind == Some(MaskKind::Skin) {
                let sample = BilinearSample::new(mask, x, y);
                let skin = js_max(sample.read(mask.plane(2)), sample.read(mask.plane(3)));
                let other = [0, 1, 4, 5].into_iter().fold(f64::NEG_INFINITY, |other, class| {
                    js_max(other, sample.read(mask.plane(class)))
                });
                smooth((skin - other - 0.05) / 0.5)
            } else {
                face_mask_weight(mask, x, y)
            } as f32;
        }
    }
    filter_handle_weights(&mut grid, handles);
    let tamed = tame_handles(&grid, handles);
    limit_folds(&mut grid, &tamed);
    Ok((grid, tamed))
}

fn filter_handle_weights(grid: &mut WeightGrid, handles: &[Handle<'_>]) {
    let (nx, ny) = (grid.nx, grid.ny);
    let mut scratch = vec![0.0f32; nx * ny];
    let mean_radius = |axis| handles.iter().fold(0.0, |sum, h| sum + h.geometry.radius[axis]) / handles.len() as f64;
    if handles[0].mask_kind.is_some() {
        let travel = |axis: usize| handles.iter().fold(f64::NEG_INFINITY, |max, h| {
            let g = &h.geometry;
            js_max(max, g.translation[axis].abs() + g.scale.abs() * g.radius[axis])
        });
        let ceil_radius = |reach: f64, cell: f64| js_max(1.0, (reach / cell).ceil()) as isize;
        let (dx, dy) = (travel(0), travel(1));
        let rx = ceil_radius(dx * 1.2, grid.cw);
        let ry = ceil_radius(dy * 1.2, grid.ch);
        filter2d_in_place(&mut grid.w, &mut scratch, nx, ny, rx, ry, Mode::Max);
        let rx = ceil_radius(js_max(mean_radius(0) * 0.03, dx * 1.8), grid.cw);
        let ry = ceil_radius(js_max(mean_radius(1) * 0.03, dy * 1.8), grid.ch);
        filter2d_in_place(&mut grid.w, &mut scratch, nx, ny, rx, ry, Mode::Mean);
        fade_at_image_edges(grid);
    } else {
        let rx = js_max(1.0, js_round(mean_radius(0) * SOFTEN / grid.cw)) as isize;
        let ry = js_max(1.0, js_round(mean_radius(1) * SOFTEN / grid.ch)) as isize;
        filter2d_in_place(&mut grid.w, &mut scratch, nx, ny, rx, ry, Mode::Min);
        filter2d_in_place(&mut grid.w, &mut scratch, nx, ny, rx, ry, Mode::Mean);
        filter2d_in_place(&mut grid.w, &mut scratch, nx, ny, rx, ry, Mode::Mean);
    }
}

fn cell_centre(grid: &WeightGrid, i: usize, j: usize) -> [f64; 2] {
    [grid.left + (i as f64 + 0.5) * grid.cw, grid.top + (j as f64 + 0.5) * grid.ch]
}

fn displacement_field(grid: &WeightGrid, handles: &[Handle<'_>]) -> Vec<[f32; 2]> {
    grid.w.iter().enumerate().map(|(k, &weight)| {
        if weight == 0.0 {
            return [0.0; 2];
        }
        let [x, y] = cell_centre(grid, k % grid.nx, k / grid.nx);
        let [sx, sy] = compose_handles(x, y, handles);
        [((sx - x) * weight as f64) as f32, ((sy - y) * weight as f64) as f32]
    }).collect()
}

fn jacobian_at(grid: &WeightGrid, field: &[[f32; 2]], k: usize) -> f64 {
    let nx = grid.nx;
    let across = |axis| (field[k + 1][axis] as f64 - field[k - 1][axis] as f64) / (2.0 * grid.cw);
    let down = |axis| (field[k + nx][axis] as f64 - field[k - nx][axis] as f64) / (2.0 * grid.ch);
    (1.0 + across(0)) * (1.0 + down(1)) - down(0) * across(1)
}

fn interior(grid: &WeightGrid) -> impl Iterator<Item = usize> {
    let (nx, ny) = (grid.nx, grid.ny);
    (1..ny - 1).flat_map(move |j| (1..nx - 1).map(move |i| j * nx + i))
}

fn tame_handles<'a>(grid: &WeightGrid, handles: &[Handle<'a>]) -> Vec<Handle<'a>> {
    let mut gain = 1.0;
    let mut current = handles.to_vec();
    for _ in 0..5 {
        let field = displacement_field(grid, &current);
        let worst = interior(grid).fold(f64::INFINITY, |worst, k| js_min(worst, jacobian_at(grid, &field, k)));
        if worst >= GAIN_FLOOR {
            break;
        }
        gain *= js_max(0.35, js_min(0.9, (1.0 - GAIN_FLOOR) / (1.0 - worst)));
        current = handles.iter().map(|handle| handle.scaled(gain)).collect();
    }
    current
}

fn limit_folds(grid: &mut WeightGrid, handles: &[Handle<'_>]) {
    let nx = grid.nx as isize;
    let neighbours = [0, -1, 1, -nx, nx, -nx - 1, -nx + 1, nx - 1, nx + 1];
    let mut scratch = Vec::new();
    for _ in 0..8 {
        let field = displacement_field(grid, handles);
        let mut next = grid.w.clone();
        let mut folded = false;
        for k in interior(grid) {
            if jacobian_at(grid, &field, k) >= MIN_JACOBIAN {
                continue;
            }
            folded = true;
            for offset in neighbours {
                let index = (k as isize + offset) as usize;
                next[index] = js_min(next[index] as f64, grid.w[index] as f64 * 0.6) as f32;
            }
        }
        if !folded {
            return;
        }
        if scratch.len() != next.len() {
            scratch.resize(next.len(), 0.0);
        }
        filter2d_into(&next, &mut grid.w, &mut scratch, grid.nx, grid.ny, 1, 1, Mode::Mean);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A line of 8 cells, filtered along its row with radius 1 (borders clamp, so the end cells count twice).
    const LINE: [f32; 8] = [0.0, 0.0, 0.5, 1.0, 1.0, 0.25, 0.0, 0.0];

    #[test]
    fn min_max_and_mean_passes_clamp_at_the_border() {
        let min = pass_along(&LINE, 8, 1, 1, false, Mode::Min);
        let max = pass_along(&LINE, 8, 1, 1, false, Mode::Max);
        let mean = pass_along(&LINE, 8, 1, 1, false, Mode::Mean);
        assert_eq!(min, [0.0, 0.0, 0.0, 0.5, 0.25, 0.0, 0.0, 0.0]);
        assert_eq!(max, [0.0, 0.5, 1.0, 1.0, 1.0, 1.0, 0.25, 0.0]);
        assert_eq!(mean[3], ((0.5f64 + 1.0 + 1.0) / 3.0) as f32);
        assert_eq!(mean[0], 0.0);
        assert_eq!(mean[7], ((0.0f64 + 0.0 + 0.0) / 3.0) as f32);
        assert_eq!(filter2d(&[2.0; 9], 3, 3, 1, 1, Mode::Mean), [1.0; 9]);
    }

    /// A column pass reads the same numbers down a column as a row pass reads along a row.
    #[test]
    fn a_vertical_pass_is_the_horizontal_pass_transposed() {
        let column = pass_along(&LINE, 1, 8, 1, true, Mode::Mean);
        assert_eq!(column, pass_along(&LINE, 8, 1, 1, false, Mode::Mean));
    }

    #[test]
    fn sample_weight_interpolates_between_cell_centres() {
        let grid = WeightGrid { left: 0.0, top: 0.0, cw: 0.5, ch: 0.5, nx: 2, ny: 2, w: vec![0.0, 1.0, 0.0, 1.0] };
        assert_eq!((sample_weight(&grid, 0.5, 0.5), sample_weight(&grid, 0.0, 0.0), sample_weight(&grid, 1.0, 1.0), sample_weight(&grid, 0.375, 0.25)), (0.5, 0.0, 1.0, 0.25));
    }

    /// A mask that is all hair: the person grid is 1 in the middle and falls to 0 at the image edge (`fadeAtImageEdges`).
    #[test]
    fn the_person_grid_fills_the_box_and_fades_at_the_image_edge() {
        let mut planes = vec![0.0f32; 6 * 16];
        planes[16..32].fill(1.0);
        let mask = Segmentation::new(4, 4, &planes).unwrap();
        let grid = build_person_weights(&mask, [0.0, 1.0, 0.0, 1.0], 0.03).unwrap();
        assert_eq!((grid.nx, grid.ny), (128, 128));
        assert_eq!(grid.w[64 * 128 + 64], 1.0);
        assert!(grid.w[0] < 0.01 && grid.w[64] < 0.1);
        // Math.round(128 * 3 / 2) = 192, the tie 4.5 -> 5 and -4.5 -> -4 are `js_round`'s, not `f64::round`'s
        assert_eq!(rows_for(128, 3.0, 2.0), 192.0);
        assert_eq!(rows_for(1, 9.5, 1.0), 10.0);
    }

    #[test]
    fn checks_grid_size_before_allocation() {
        assert_eq!(checked_grid_cells(128, 8191.0), Ok(MAX_GRID_CELLS - 128));
        assert_eq!(checked_grid_cells(128, 8192.0), Ok(MAX_GRID_CELLS));
        for rows in [8193.0, f64::INFINITY, f64::NAN, -1.0, 0.0, 8.5] {
            assert_eq!(checked_grid_cells(128, rows), Err(Error::GridLimit));
        }
        assert_eq!(checked_grid_cells(usize::MAX, 2.0), Err(Error::GridLimit));
    }

    #[test]
    fn a_point_is_inside_a_polygon_by_even_odd_crossings() {
        let square = [[0.25, 0.25], [0.75, 0.25], [0.75, 0.75], [0.25, 0.75]];
        assert!(inside_polygon(&square, 0.5, 0.5));
        assert!(!inside_polygon(&square, 0.9, 0.5) && !inside_polygon(&square, 0.5, 0.1));
        assert!(!inside_polygon(&[], 0.5, 0.5));
    }
    #[test]
    fn stored_xy_displacements_feed_the_interior_jacobian() {
        let grid = WeightGrid {
            left: 0.0, top: 0.0, cw: 0.125, ch: 0.125, nx: 3, ny: 3,
            w: vec![0.0, 0.15, 0.3, 0.4, 0.5, 0.6, 0.7, 0.85, 1.0],
        };
        let mut handle = Handle::from(crate::face::context::HandleGeometry {
            centre: [0.1875; 2], radius: [1.0; 2], translation: [0.013, -0.021],
            scale: 0.0, confidence: 1.0, matrix: None,
        });
        handle.flat_radius = 0.9;
        let field = displacement_field(&grid, &[handle]);
        // All sampled points lie in the flat core. The JS Float32Array stores
        // -translation * weight on each axis before Number central differences.
        assert_eq!(jacobian_at(&grid, &field, 4), 1.0483999998416753);
        assert_eq!(interior(&grid).collect::<Vec<_>>(), [4]);
    }
    #[test]
    fn row_count_rounds_half_up_above_the_minimum() {
        assert_eq!(rows_for(128, 17.0, 256.0), 9.0);
    }
    #[test]
    fn mean_pass_stores_f32_before_filtering_columns() {
        let values = [0.13, 0.28, 0.51, 0.73, 0.89, 0.17, 0.31, 0.46, 0.92];
        let out = filter2d(&values, 3, 3, 1, 1, Mode::Mean);
        assert_eq!([out[5].to_bits(), out[6].to_bits()], [0x3f0962fc, 0x3f0048d2]);
    }

    #[test]
    fn handle_grid_rounds_at_half_and_rejects_oversize_before_allocation() {
        let planes = [0.0; 24];
        let mask = Segmentation::new(2, 2, &planes).unwrap();
        let mut handle = Handle::from(crate::face::context::HandleGeometry {
            centre: [0.5; 2], radius: [0.01; 2], translation: [0.0; 2],
            scale: 0.0, confidence: 1.0, matrix: None,
        });
        for nx in [128, 256] {
            handle.skin_mask = (nx == 256).then_some(mask);
            for (rows, expected) in [(8.5_f64.next_down(), 8), (8.5, 9), (8.5_f64.next_up(), 9)] {
                let bounds = [0.0, 1.0, 0.0, rows / nx as f64];
                let (grid, _) = build_handle_weights(&mask, std::slice::from_ref(&handle), bounds).unwrap();
                assert_eq!((grid.nx, grid.ny, grid.w.len()), (nx, expected, nx * expected));
            }
            for width in [0.0, f64::MIN_POSITIVE, 1e-12] {
                let result = build_handle_weights(&mask, std::slice::from_ref(&handle), [0.0, width, 0.0, 1.0]);
                assert_eq!(result.err().map(|err| err.code()), Some(-8));
            }
        }
    }

    /// The decay body of limit_folds runs on no golden case (a panic inside it passes every lane), so it is driven directly here: a
    /// strong off-centre handle over an all-1 grid folds the centre cell's Jacobian below the limit, which is what gates the body.
    #[test]
    fn limit_folds_eases_a_folding_grid() {
        let mut grid = WeightGrid { left: 0.0, top: 0.0, cw: 0.2, ch: 0.2, nx: 5, ny: 5, w: vec![1.0; 25] };
        let handle = Handle::from(crate::face::context::HandleGeometry {
            centre: [0.4, 0.5], radius: [0.35, 0.35], translation: [-0.5, 0.0],
            scale: 0.0, confidence: 1.0, matrix: None,
        });
        let before = grid.clone();
        let field = displacement_field(&grid, &[handle.clone()]);
        assert!(jacobian_at(&grid, &field, 2 * 5 + 2) < MIN_JACOBIAN, "the centre cell must fold or the decay body never runs");
        limit_folds(&mut grid, &[handle]);
        assert!(grid.w[2 * 5 + 2] < before.w[2 * 5 + 2], "the decay body must have run");
        // Recorded from the unmutated build (f32 bits): the eased centre cell and a far corner the decay spread reaches.
        assert_eq!([grid.w[2 * 5 + 2].to_bits(), grid.w[0].to_bits()], [1058642330, 1064607562]);
    }

}
