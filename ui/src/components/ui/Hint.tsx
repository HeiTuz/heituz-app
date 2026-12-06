import { cloneElement, isValidElement, useRef, useState, type ReactElement, type ReactNode, type SyntheticEvent } from "react";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import { useHintSupported } from "./anchorSupport";

/**
 * A hint for any element that is not a button (a button takes `title` and shows the same hint). It costs nothing until it is used:
 * - server rendering and the first client render draw the child alone, with no hint text in the markup, so a text query never finds a second copy;
 * - the first pointer-enter or focus on the child mounts the astryx Tooltip as a sibling (no wrapper element, the child is not re-parented or
 *   remounted) already open, since the enter event has happened;
 * - it is off where there is no hover (phones) and where CSS anchor positioning is missing (the hint would land at the page corner).
 * The child has to be one element that takes `onPointerEnter` and `onFocus`, and its own handlers still run.
 */
export interface HintProps {
  content: ReactNode;
  children: ReactElement<{ onPointerEnter?: (event: SyntheticEvent) => void; onFocus?: (event: SyntheticEvent) => void }>;
  placement?: "above" | "below" | "start" | "end";
}

export function Hint({ content, children, placement = "above" }: HintProps) {
  const supported = useHintSupported();
  const [armed, setArmed] = useState(false);
  const anchor = useRef<HTMLElement | null>(null);
  if (!supported || !isValidElement(children)) return children;
  const arm = (original?: (event: SyntheticEvent) => void) => (event: SyntheticEvent) => {
    anchor.current = event.currentTarget as HTMLElement;
    setArmed(true);
    original?.(event);
  };
  return (
    <>
      {cloneElement(children, { onPointerEnter: arm(children.props.onPointerEnter), onFocus: arm(children.props.onFocus) })}
      {armed ? <Tooltip anchorRef={anchor} content={content} placement={placement} isDefaultOpen /> : null}
    </>
  );
}
