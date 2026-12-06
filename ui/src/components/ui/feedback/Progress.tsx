import { ProgressBar } from "@astryxdesign/core/ProgressBar";

export interface ProgressProps {
  /** The accessible name; it is shown unless `labelHidden`. */
  readonly label: string;
  readonly value?: number;
  readonly max?: number;
  /** No known end: a moving bar instead of a filled one. */
  readonly indeterminate?: boolean;
  readonly labelHidden?: boolean;
  readonly showValue?: boolean;
  readonly className?: string;
  readonly "data-testid"?: string;
}

/**
 * A progress bar (role="progressbar" with its value). It is not a live region: a screen reader reads the value on demand, and a list of
 * running jobs with a live region on every bar would announce each tick. Pass the changing words through a StatusNote when they must be spoken.
 */
export function Progress({ label, value, max, indeterminate, labelHidden, showValue, className, "data-testid": testId }: ProgressProps) {
  return (
    <ProgressBar
      label={label}
      value={value}
      max={max}
      isIndeterminate={indeterminate}
      isLabelHidden={labelHidden}
      hasValueLabel={showValue}
      className={className}
      data-testid={testId}
    />
  );
}
