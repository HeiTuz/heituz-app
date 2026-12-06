import { createElement, type ElementType, type ReactElement } from "react";
import { RenderBoundary } from "../RenderBoundary";

/**
 * A node of the canvas that stops its own render errors: the node that cannot be drawn is replaced by a card (with the node's id and a retry) and the rest of
 * the graph stays on screen. The boundary adds no element of its own, so React Flow measures the node as before. It tries again when the node's data changes.
 * The wrapped components are made once (outside the canvas), so React Flow keeps its node types stable.
 */
export function guardNode<P extends { readonly id: string; readonly data: unknown }>(Node: ElementType<P>): (props: P) => ReactElement {
  const Guarded = (props: P): ReactElement => (
    <RenderBoundary scope="node" label={props.id} resetKeys={[props.data]}>{createElement(Node, props)}</RenderBoundary>
  );
  Guarded.displayName = `Guarded(${typeof Node === "string" ? Node : (Node as { displayName?: string; name?: string }).displayName ?? (Node as { name?: string }).name ?? "Node"})`;
  return Guarded;
}
