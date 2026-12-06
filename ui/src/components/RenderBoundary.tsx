import { Component, type ErrorInfo, type ReactNode } from "react";
import { translateStored } from "../i18n/translate";
import { Button, EmptyState } from "./ui";
import "../styles/render-boundary.css";

/**
 * Where a render error is stopped: `app` is the whole page (nothing else is left to draw), `screen` the workspace beside the navigation, `panel` one panel
 * (the right panel, the node screen's overlays), `node` one node of the canvas. A boundary only catches what throws while React draws its children; an
 * error in an event handler or a request is handled where it happens.
 */
export type BoundaryScope = "app" | "screen" | "panel" | "node";

/** True when the keys that were given differ from the ones before, so a boundary that caught an error may try its children again. */
export function resetKeysChanged(before: readonly unknown[] | undefined, after: readonly unknown[] | undefined): boolean {
  if (before === after) return false;
  if (!before || !after || before.length !== after.length) return true;
  return before.some((key, index) => !Object.is(key, after[index]));
}

const MAX_DETAIL = 200;

/** The error as one short line: the message of an Error, or the text of what was thrown. */
export function errorLine(error: unknown): string {
  const text = error instanceof Error ? error.message || error.name : String(error);
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > MAX_DETAIL ? `${line.slice(0, MAX_DETAIL - 1)}…` : line;
}

interface FallbackProps {
  readonly scope: BoundaryScope;
  readonly label?: string;
  readonly error: unknown;
  readonly onRetry: () => void;
  /** A panel that floats over its screen (its place is the corner of the screen, not a cell of a layout). */
  readonly floating?: boolean;
}

/**
 * What stands in for what could not be drawn: what happened, that the rest of the screen still works, and the way to try again. A screen, a
 * panel or a node is an `EmptyState` (the reason, the retry and, for a screen, a reload). The whole page is plain elements: when it fails the
 * astryx layer may be what failed, and nothing else is left to draw it with. Both read the stored language, so neither needs the store.
 */
export function RenderBoundaryFallback({ scope, label, error, onRetry, floating = false }: FallbackProps) {
  const t = translateStored;
  const whole = scope === "app";
  // A screen is drawn from lazy chunks, and React.lazy keeps a failed load: after an in-place update drops the old chunks, drawing again fails the same way. Only a reload gets the new ones.
  const canReload = whole || scope === "screen";
  const title = t(whole ? "errorBoundary.app.title" : scope === "node" ? "errorBoundary.node.title" : scope === "screen" ? "errorBoundary.screen.title" : "errorBoundary.panel.title");
  const body = t(whole ? "errorBoundary.app.body" : "errorBoundary.part.body");
  const detail = `${label ? `${t("errorBoundary.where", { label })} · ` : ""}${t("errorBoundary.detail", { message: errorLine(error) })}`;
  const reload = (): void => window.location.reload();
  return <section className={`render-boundary render-boundary--${scope}${floating ? " render-boundary--floating" : ""}`} role="alert" data-testid="render-boundary" data-scope={scope}>
    {whole ? <WholePage title={title} body={body} onRetry={onRetry} onReload={reload} t={t} /> : (
      <EmptyState compact={scope !== "screen"} headingLevel={2} title={title} description={body}
        actions={<>
          <Button variant="primary" className="nodrag" data-testid="render-boundary-retry" onClick={onRetry}>{t("errorBoundary.retry")}</Button>
          {canReload ? <Button variant="secondary" data-testid="render-boundary-reload" onClick={reload}>{t("errorBoundary.reload")}</Button> : null}
        </>} />
    )}
    <p className="render-boundary__detail">{detail}</p>
  </section>;
}

/** The page's own card: plain elements, the dialogs' buttons. */
function WholePage({ title, body, onRetry, onReload, t }: { title: string; body: string; onRetry: () => void; onReload: () => void; t: typeof translateStored }) {
  return <>
    <h2 className="render-boundary__title">{title}</h2>
    <p className="render-boundary__body">{body}</p>
    <div className="render-boundary__actions">
      <button type="button" className="modal__btn nodrag" data-testid="render-boundary-retry" onClick={onRetry}>{t("errorBoundary.retry")}</button>
      <button type="button" className="modal__btn modal__btn--secondary" data-testid="render-boundary-reload" onClick={onReload}>{t("errorBoundary.reload")}</button>
    </div>
  </>;
}

interface Props {
  readonly scope: BoundaryScope;
  /** What was being drawn (a node's id), told in the fallback. */
  readonly label?: string;
  /** The children are tried again when any of these changes (the data of a node, the screen that is open). */
  readonly resetKeys?: readonly unknown[];
  readonly floating?: boolean;
  readonly children: ReactNode;
}

interface State { readonly failure: { readonly error: unknown } | null }

export class RenderBoundary extends Component<Props, State> {
  state: State = { failure: null };

  static getDerivedStateFromError(error: unknown): State { return { failure: { error } }; }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error(`[heituz] could not draw ${this.props.scope}${this.props.label ? ` ${this.props.label}` : ""}`, error, info.componentStack);
  }

  componentDidUpdate(before: Props): void {
    if (this.state.failure && resetKeysChanged(before.resetKeys, this.props.resetKeys)) this.setState({ failure: null });
  }

  private retry = (): void => { this.setState({ failure: null }); };

  render(): ReactNode {
    const { failure } = this.state;
    if (!failure) return this.props.children;
    return <RenderBoundaryFallback scope={this.props.scope} label={this.props.label} error={failure.error} onRetry={this.retry} floating={this.props.floating} />;
  }
}
