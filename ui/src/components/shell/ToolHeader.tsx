import type { ReactNode } from "react";
import { Heading, Text, Toolbar } from "../ui";

export interface ToolHeaderProps {
  /** The tool's title (a section of a screen, a panel): a level-2 heading under the screen's own. */
  readonly title: string;
  readonly description?: string;
  /** The toolbar's accessible name. Required: a row of tools without one is an unnamed toolbar. */
  readonly toolsLabel: string;
  /** The tools at the row's start (a segmented control, a filter). */
  readonly tools?: ReactNode;
  /** The tools at the row's end (the action that does the thing). */
  readonly actions?: ReactNode;
  readonly className?: string;
  readonly "data-testid"?: string;
}

/**
 * A tool's head: its title, one supporting sentence and a toolbar (astryx Toolbar) of the tools under it. The sentence and the toolbar are
 * left out when there is nothing to put in them. For a part of a screen (the form, the editor, a list); the screen's own head is `PageHeader`.
 */
export function ToolHeader({ title, description, toolsLabel, tools, actions, className, "data-testid": testId }: ToolHeaderProps) {
  return (
    <div className={`tool-header${className ? ` ${className}` : ""}`} data-testid={testId}>
      <Heading level={2} className="tool-header__title">{title}</Heading>
      {description ? <Text className="tool-header__description" color="secondary">{description}</Text> : null}
      {tools || actions ? <Toolbar label={toolsLabel} size="sm" startContent={tools} endContent={actions} className="tool-header__tools" /> : null}
    </div>
  );
}
