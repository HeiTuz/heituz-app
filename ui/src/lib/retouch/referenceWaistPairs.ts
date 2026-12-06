import { waistChain, WAIST_CHAIN_A, WAIST_CHAIN_B } from "./referenceRanges.ts";

export type ReferenceWaistPair = {
  src: { x: number; y: number };
  dst: { x: number; y: number };
};

export function referenceWaistPairs(record: ArrayLike<number>): ReferenceWaistPair[] {
  const chainA = waistChain(record, WAIST_CHAIN_A);
  const chainB = waistChain(record, WAIST_CHAIN_B);
  const a1 = chainA[1];
  const b1 = chainB[1];
  const midX = (a1.x + b1.x) * 0.5;
  const midY = (a1.y + b1.y) * 0.5;
  const lenB = Math.hypot(midX - b1.x, midY - b1.y);
  if (lenB === 0) throw new Error("degenerate waist direction");
  const uB = { x: (midX - b1.x) / lenB, y: (midY - b1.y) / lenB };
  const lenA = Math.hypot(midX - a1.x, midY - a1.y);
  if (lenA === 0) throw new Error("degenerate waist direction");
  const uA = { x: (midX - a1.x) / lenA, y: (midY - a1.y) / lenA };
  const pairs: ReferenceWaistPair[] = [];
  for (let i = 0; i < chainB.length; i++) {
    pairs.push({ src: chainB[i], dst: { x: chainB[i].x + uB.x, y: chainB[i].y + uB.y } });
  }
  for (let i = 0; i < chainA.length; i++) {
    pairs.push({ src: chainA[i], dst: { x: chainA[i].x + uA.x, y: chainA[i].y + uA.y } });
  }
  return pairs;
}
