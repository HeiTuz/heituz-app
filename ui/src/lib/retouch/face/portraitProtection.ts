import type { DetectionResult, Landmark } from "../detectTypes";
import type { FeatureRegion } from "./handle";
import { topologyOf, type FaceTopology } from "./topology";

function bounds(points: readonly Landmark[], margin: number): FeatureRegion {
  const left = Math.min(...points.map((p) => p.x)), right = Math.max(...points.map((p) => p.x));
  const top = Math.min(...points.map((p) => p.y)), bottom = Math.max(...points.map((p) => p.y));
  return { x: (left + right) / 2, y: (top + bottom) / 2, xx: 1, xy: 0, yx: 0, yy: 1,
    halfWidth: (right - left) / 2 + margin, halfHeight: (bottom - top) / 2 + margin, feather: Math.max(margin, 0.003) };
}

export function portraitProtection(detection: DetectionResult, selected: number, topo: FaceTopology = topologyOf(detection)): FeatureRegion[] {
  const regions = (detection.faces ?? []).flatMap((points, index) => {
    if (index === selected || points.length < topo.minPoints) return [];
    const width = Math.abs(points[topo.widthEnds[1]].x - points[topo.widthEnds[0]].x);
    return [bounds(points.slice(0, topo.minPoints), width * 0.12)];
  });
  for (const pose of detection.poses ?? []) for (const indices of [[15, 17, 19, 21], [16, 18, 20, 22]]) {
    const points = indices.map((index) => pose[index]).filter((p): p is Landmark => Boolean(p) && (p.visibility ?? 0) > 0.5);
    if (points.length < 2) continue;
    const palm = Math.hypot((points[0].x - points[1].x), (points[0].y - points[1].y));
    regions.push(bounds(points, Math.max(0.005, palm * 0.4)));
  }
  return regions;
}
