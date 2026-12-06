import { useLayoutEffect, useRef, type ReactNode } from "react";

export function CanvasStageArea({ children }: { readonly children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const area = ref.current;
    if (!area) return;
    const update = () => area.style.setProperty("--canvas-stage-height", `${area.clientHeight}px`);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(area);
    return () => observer.disconnect();
  }, []);
  return <div className="canvas-stage-area" ref={ref}>{children}</div>;
}
