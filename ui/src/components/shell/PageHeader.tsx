import type { ReactNode } from "react";
import { Heading, Text } from "../ui";

export interface PageHeaderProps {
  /** The screen's title. The screen's bundle hands the string in (the dictionary or its own `ui<bundle>` module): the header has no words of its own. */
  readonly title: string;
  /** One sentence under the title: what the screen is for, or what to do first. */
  readonly description?: string;
  /** The screen's controls at the title's end (a button, a menu). The title keeps the row's first place. */
  readonly actions?: ReactNode;
  /** The title's id, for a region that names itself by it (`aria-labelledby`). */
  readonly titleId?: string;
  readonly className?: string;
  readonly "data-testid"?: string;
}

/**
 * The head of a screen: the title, one supporting sentence and the screen's actions, in the shell's one grammar. It draws no menu, no account
 * or notice (the common area does that) and no tools (`ToolHeader` is the row of tools under it). The title is a level-1 heading, so a screen
 * that mounts it has one h1. Mounted by the screens' bundles (not by the shell, wave 2).
 */
export function PageHeader({ title, description, actions, titleId, className, "data-testid": testId }: PageHeaderProps) {
  return (
    <header className={`page-header${className ? ` ${className}` : ""}`} data-testid={testId}>
      <div className="page-header__text">
        <Heading level={1} id={titleId} className="page-header__title">{title}</Heading>
        {description ? <Text className="page-header__description" color="secondary">{description}</Text> : null}
      </div>
      {actions ? <div className="page-header__actions">{actions}</div> : null}
    </header>
  );
}
