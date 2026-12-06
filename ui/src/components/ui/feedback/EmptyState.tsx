import type { ReactNode } from "react";
import { EmptyState as AstryxEmptyState } from "@astryxdesign/core/EmptyState";

export interface EmptyStateProps {
  readonly title: string;
  readonly description?: string;
  readonly icon?: ReactNode;
  /** The next step, as buttons. */
  readonly actions?: ReactNode;
  readonly headingLevel?: 1 | 2 | 3 | 4 | 5 | 6;
  readonly compact?: boolean;
  readonly className?: string;
  readonly "data-testid"?: string;
}

/** Nothing here yet, said as a title, a line of explanation and what to do next. The class name and test id sit on the root. */
export function EmptyState({ compact, className, "data-testid": testId, ...rest }: EmptyStateProps) {
  return <AstryxEmptyState {...rest} isCompact={compact} className={className} data-testid={testId} />;
}
