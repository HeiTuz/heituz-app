import { Skeleton as AstryxSkeleton } from "@astryxdesign/core/Skeleton";

export interface SkeletonProps {
  readonly width?: number | string;
  readonly height?: number | string;
  readonly className?: string;
  readonly "data-testid"?: string;
}

/** A grey stand-in for content that is still loading. It is hidden from assistive technology: the loading state is announced where the wait begins. */
export function Skeleton({ width, height, className, "data-testid": testId }: SkeletonProps) {
  return <AstryxSkeleton width={width} height={height} className={className} data-testid={testId} />;
}
