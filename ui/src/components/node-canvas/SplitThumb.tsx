import { useId } from "react";

/**
 * The small picture of one result file of a split node. A transparent PNG (a layer, a cut-out) is drawn over a checkerboard so its transparent part can be
 * told from a part that is the surface's own colour; the base image is opaque and has none. The picture is decoration: the button around it is named by its label.
 */
export function SplitThumb({ src, transparent }: { readonly src: string; readonly transparent: boolean }) {
  const pattern = useId();
  return <span className="split-thumb">
    {transparent ? <svg aria-hidden="true" width="100%" height="100%">
      <defs><pattern id={pattern} width="12" height="12" patternUnits="userSpaceOnUse">
        <rect width="12" height="12" className="split-thumb__checker-a" />
        <path d="M0 0h6v6H0zM6 6h6v6H6z" className="split-thumb__checker-b" />
      </pattern></defs>
      <rect width="100%" height="100%" fill={`url(#${pattern})`} />
    </svg> : null}
    <img src={src} alt="" loading="lazy" decoding="async" draggable={false} />
  </span>;
}
