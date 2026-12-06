import { sampleFlow } from "./flow.mjs";

// Backward p -> q must return q -> p, with all four reverse samples valid.
export function waistConsistentFlow(forward, reverse, tolerance = 1) {
  const valid = new Uint8Array(forward.valid.length);
  for (let k = 0; k < valid.length; k++) {
    if (!forward.valid[k]) continue;
    const x = forward.x0 + (k % forward.cols + 0.5) * forward.step + forward.dx[k];
    const y = forward.y0 + (Math.floor(k / forward.cols) + 0.5) * forward.step + forward.dy[k];
    const fx = (x - reverse.x0) / reverse.step - 0.5;
    const fy = (y - reverse.y0) / reverse.step - 0.5;
    if (fx < 0 || fy < 0 || fx >= reverse.cols - 1 || fy >= reverse.rows - 1) continue;
    const c = Math.floor(fx), r = Math.floor(fy);
    if (![r * reverse.cols + c, r * reverse.cols + c + 1,
      (r + 1) * reverse.cols + c, (r + 1) * reverse.cols + c + 1].every((i) => reverse.valid[i])) continue;
    const back = sampleFlow(reverse, x, y);
    if (back && Math.hypot(forward.dx[k] + back.dx, forward.dy[k] + back.dy) <= tolerance) valid[k] = 1;
  }
  return { ...forward, valid };
}
