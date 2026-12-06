/** Where a first view may put the graph: the zoom it must stay readable at, and the chrome its top-left corner must clear. */
export interface ReadableFit {
  readonly bounds: { readonly x: number; readonly y: number };
  readonly floor: number;
  readonly clear: { readonly left: number; readonly top: number };
}

export interface Viewport { readonly x: number; readonly y: number; readonly zoom: number }

/**
 * Fitting a large graph shrinks it until its buttons and text cannot be used, and a graph the zoom limit stops from fitting is
 * centred with its top-left under the chrome. This keeps the zoom at the floor and starts at the graph's top-left corner, with
 * the rest reached by panning. Null when the fitted view is already readable and clear.
 */
export function readableViewport(current: Viewport, fit: ReadableFit): Viewport | null {
  const zoom = Math.max(current.zoom, fit.floor);
  const rezoomed = zoom !== current.zoom;
  const keepX = !rezoomed && fit.bounds.x * zoom + current.x >= fit.clear.left;
  const keepY = !rezoomed && fit.bounds.y * zoom + current.y >= fit.clear.top;
  if (keepX && keepY) return null;
  return {
    x: keepX ? current.x : fit.clear.left - fit.bounds.x * zoom,
    y: keepY ? current.y : fit.clear.top - fit.bounds.y * zoom,
    zoom,
  };
}
