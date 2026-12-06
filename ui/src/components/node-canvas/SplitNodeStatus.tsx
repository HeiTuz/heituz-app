/**
 * What a split node is doing now, as one line with a turning mark so it does not look stopped (the request takes about a minute), and the same words in a
 * live region that is always on the page, so a screen reader hears the change: a region that appears together with its words is often missed.
 * The line itself carries no role; the notes that stay on the node (out of date, no key) are not announced each time the canvas opens.
 */
export function SplitNodeStatus({ text, testId }: { readonly text: string | null; readonly testId: string }) {
  return <>
    {text ? <small className="split-node__status" data-testid={testId}><span className="split-node__spinner" aria-hidden="true" />{text}</small> : null}
    <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">{text ?? ""}</span>
  </>;
}
