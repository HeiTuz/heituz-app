import { useEffect, useState } from "react";

/** Reads the decoded original asset, never a requested size or thumbnail. */
export function useImagePixelSize(src: string | null | undefined) {
  const [result, setResult] = useState<{ src: string; label: string } | null>(null);
  useEffect(() => {
    if (!src) return;
    let active = true;
    const image = new Image();
    image.onload = () => {
      if (active && image.naturalWidth > 0 && image.naturalHeight > 0) {
        setResult({ src, label: `${image.naturalWidth}×${image.naturalHeight}` });
      }
    };
    image.src = src;
    return () => { active = false; image.onload = null; };
  }, [src]);
  return result && result.src === src ? result.label : null;
}
