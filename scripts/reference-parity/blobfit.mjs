// Shared fitter for local blob templates (translation + linear part, compact kernel) against the reference flow field, used by
// scripts/fit-reference-body-blobs.mjs and scripts/fit-reference-face-blobs.mjs. The caller supplies the geometry: where a blob
// sits for a placement (spec, side, ou, ov) and which placements are allowed. For a fixed placement the values are a
// ridge least-squares solve; placements are searched on a coarse grid, then a finer one, one blob at a time, then refined
// in turn. Outside the changed box the fit sees zero moves, so no blob reaches past what the reference touched. A fit whose move
// falls short of the reference's is scaled up to `magnitudeFloor`.
import { kernel } from "../../ui/src/lib/retouch/bodyBlobGeometry.ts";

const OUTSIDE_STEP = 24;

/** Valid flow cells, plus zero-move cells on a coarse grid outside the changed box, where the reference left every pixel. */
export function cellsOf(flow, size) {
  const cells = [];
  // Body flows store the changed box as roi; face flows store only the grid origin.
  const roi = flow.roi ?? [flow.x0, flow.y0, flow.x0 + flow.cols * flow.step, flow.y0 + flow.rows * flow.step];
  for (let k = 0; k < flow.dx.length; k += 1) {
    if (!flow.valid[k]) continue;
    cells.push({ x: roi[0] + (k % flow.cols + 0.5) * flow.step, y: roi[1] + (Math.floor(k / flow.cols) + 0.5) * flow.step, dx: flow.dx[k], dy: flow.dy[k] });
  }
  const [x0, y0, x1, y1] = roi;
  for (let y = OUTSIDE_STEP / 2; y < size.height; y += OUTSIDE_STEP) {
    for (let x = OUTSIDE_STEP / 2; x < size.width; x += OUTSIDE_STEP) {
      if (x >= x0 && x < x1 && y >= y0 && y < y1) continue;
      cells.push({ x, y, dx: 0, dy: 0 });
    }
  }
  return cells;
}

function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c += 1) {
    let pivot = c;
    for (let r = c + 1; r < n; r += 1) if (Math.abs(M[r][c]) > Math.abs(M[pivot][c])) pivot = r;
    [M[c], M[pivot]] = [M[pivot], M[c]];
    if (Math.abs(M[c][c]) < 1e-12) continue;
    for (let r = 0; r < n; r += 1) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k += 1) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => (Math.abs(row[i]) < 1e-12 ? 0 : row[n] / row[i]));
}

/**
 * geometry: { frames(spec, ou, ov) -> BlobFrame[] (one per side, or one for a centre blob), allowed(placement) -> bool,
 * minRadius, coarse: number[], radii: number[], fine: number, ridge, magnitudeFloor }.
 */
export function createBlobFitter(geometry) {
  /** Per cell, the 6 x/y feature pairs of one placed blob on every side it has (zero outside the kernels). */
  function features(cells, placement) {
    const rows = [];
    for (const frame of geometry.frames(placement.spec, placement.ou, placement.ov)) {
      for (let i = 0; i < cells.length; i += 1) {
        const px = (cells[i].x - frame.cx) / frame.h, py = (cells[i].y - frame.cy) / frame.h;
        const u = px * frame.eu.x + py * frame.eu.y, v = px * frame.ev.x + py * frame.ev.y;
        const w = kernel(Math.hypot(u, v) / placement.r);
        if (w === 0) continue;
        // Unknowns: tu, tv, m00, m01, m10, m11; local (du, dv) = w (t + M (u, v)), image d = h (du eu + dv ev).
        const lu = [w, 0, w * u, w * v, 0, 0], lv = [0, w, 0, 0, w * u, w * v];
        rows.push({ i, fx: lu.map((a, j) => frame.h * (a * frame.eu.x + lv[j] * frame.ev.x)), fy: lu.map((a, j) => frame.h * (a * frame.eu.y + lv[j] * frame.ev.y)) });
      }
    }
    return rows;
  }

  /** Joint ridge solve for all placements; returns values per placement and the residual energy. */
  function fit(cells, placements, total) {
    const blocks = placements.map((p) => features(cells, p));
    const n = placements.length * 6;
    const A = Array.from({ length: n }, () => new Float64Array(n));
    const b = new Float64Array(n);
    const perCell = new Map();
    blocks.forEach((rows, k) => rows.forEach((row) => {
      if (!perCell.has(row.i)) perCell.set(row.i, []);
      perCell.get(row.i).push({ k, row });
    }));
    for (const [i, entries] of perCell) {
      const fx = new Float64Array(n), fy = new Float64Array(n);
      for (const { k, row } of entries) for (let j = 0; j < 6; j += 1) { fx[k * 6 + j] += row.fx[j]; fy[k * 6 + j] += row.fy[j]; }
      for (let a = 0; a < n; a += 1) {
        if (fx[a] === 0 && fy[a] === 0) continue;
        b[a] += fx[a] * cells[i].dx + fy[a] * cells[i].dy;
        for (let c = 0; c < n; c += 1) A[a][c] += fx[a] * fx[c] + fy[a] * fy[c];
      }
    }
    for (let a = 0; a < n; a += 1) A[a][a] += geometry.ridge * cells.length;
    const x = solve(A.map((row) => Array.from(row)), Array.from(b));
    let residual = total;
    for (const [i, entries] of perCell) {
      let mx = 0, my = 0;
      for (const { k, row } of entries) for (let j = 0; j < 6; j += 1) { mx += row.fx[j] * x[k * 6 + j]; my += row.fy[j] * x[k * 6 + j]; }
      residual += (cells[i].dx - mx) ** 2 + (cells[i].dy - my) ** 2 - cells[i].dx ** 2 - cells[i].dy ** 2;
    }
    return { values: placements.map((_, k) => x.slice(k * 6, k * 6 + 6)), residual };
  }

  function search(cells, fixed, spec, total) {
    let best = null;
    const tryAt = (ou, ov, r) => {
      const placement = { spec, ou, ov, r };
      if (r < geometry.minRadius || !geometry.allowed(placement)) return;
      const result = fit(cells, [...fixed, placement], total);
      if (!best || result.residual < best.residual) best = { placement, ...result };
    };
    for (const ou of geometry.coarse) for (const ov of geometry.coarse) for (const r of geometry.radii) tryAt(ou, ov, r);
    if (!best) return null;
    const { ou, ov, r } = best.placement;
    for (let i = -2; i <= 2; i += 1) for (let j = -2; j <= 2; j += 1) for (const k of [0.85, 1, 1.15]) tryAt(ou + i * geometry.fine, ov + j * geometry.fine, r * k);
    return best;
  }

  /** Our move over the reference's on the cells the reference moved more than 0.5px, as the measure scripts report it. */
  function magnitudeRatio(cells, placements, values) {
    const model = new Map();
    placements.forEach((p, k) => features(cells, p).forEach((row) => {
      const m = model.get(row.i) ?? [0, 0];
      for (let j = 0; j < 6; j += 1) { m[0] += row.fx[j] * values[k][j]; m[1] += row.fy[j] * values[k][j]; }
      model.set(row.i, m);
    }));
    let ours = 0, theirs = 0;
    cells.forEach((cell, i) => {
      const magnitude = Math.hypot(cell.dx, cell.dy);
      if (magnitude <= 0.5) return;
      theirs += magnitude;
      const m = model.get(i);
      if (m) ours += Math.hypot(m[0], m[1]);
    });
    return theirs > 0 ? ours / theirs : 0;
  }

  const round = (v, d = 4) => Math.round(v * 10 ** d) / 10 ** d;

  /** Fits the blobs of one key end; returns the rounded values and the fit summary. */
  function fitEnd(cells, specs) {
    const total = cells.reduce((s, c) => s + c.dx ** 2 + c.dy ** 2, 0);
    let placements = [];
    for (const spec of specs) {
      const found = search(cells, placements, spec, total);
      if (!found) return null;
      placements = [...placements, found.placement];
    }
    for (let pass = 0; pass < 2; pass += 1) {
      for (let k = 0; k < placements.length; k += 1) {
        const others = placements.filter((_, j) => j !== k);
        const best = search(cells, others, placements[k].spec, total).placement;
        placements = [...others.slice(0, k), best, ...others.slice(k)];
      }
    }
    const result = fit(cells, placements, total);
    const ratio = magnitudeRatio(cells, placements, result.values);
    const gain = ratio > 0 && ratio < geometry.magnitudeFloor ? geometry.magnitudeFloor / ratio : 1;
    const blobs = placements.map((p, k) => ({ ou: round(p.ou, 2), ov: round(p.ov, 2), r: round(p.r, 2),
      t: result.values[k].slice(0, 2).map((v) => round(v * gain)), m: result.values[k].slice(2).map((v) => round(v * gain)) }));
    return { blobs, explained: 1 - result.residual / total, ratio, gain };
  }

  return { fitEnd };
}

/** One generated-file line per key, with unquoted keys like hand-written TypeScript. */
export function emitLine(key, ends) {
  return `  ${key}: ${JSON.stringify(ends).replace(/"(\w+)":/g, "$1: ").replace(/,/g, ", ")},`;
}
