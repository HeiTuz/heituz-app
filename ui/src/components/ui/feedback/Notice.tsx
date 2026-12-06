import type { ReactNode } from "react";
import { Banner, type BannerStatus } from "@astryxdesign/core/Banner";
import "../../../styles/ui-feedback.css";
import { PhosphorIcon } from "../../icons/PhosphorIcon";
import { STATUS_TONES, type StatusTone } from "./statusTones";

type NoticeTone = Extract<StatusTone, "error" | "warning" | "done" | "info">;

const BANNER_STATUS: Record<NoticeTone, BannerStatus> = { error: "error", warning: "warning", done: "success", info: "info" };

export interface NoticeProps {
  readonly tone: NoticeTone;
  /** An error that stops the work until the user acts: the band is drawn inverted. Only errors use it. */
  readonly blocking?: boolean;
  readonly title: ReactNode;
  readonly children?: ReactNode;
  readonly onDismiss?: () => void;
  /** The close button's accessible name; required with `onDismiss`. */
  readonly dismissLabel?: string;
  readonly endContent?: ReactNode;
  readonly className?: string;
  readonly "data-testid"?: string;
}

/** A one-band message across a screen or a panel (Banner), in the same status grammar as StatusNote: the tone's icon, the title, an alert role for errors. */
export function Notice({ tone, blocking, title, children, onDismiss, dismissLabel, endContent, className, "data-testid": testId }: NoticeProps) {
  return (
    <Banner
      status={BANNER_STATUS[tone]}
      title={title}
      description={children}
      icon={<PhosphorIcon name={STATUS_TONES[tone].icon} size={18} />}
      collapsible={false}
      isDismissable={onDismiss !== undefined}
      onDismiss={onDismiss}
      dismissLabel={dismissLabel}
      endContent={endContent}
      role={tone === "error" ? "alert" : undefined}
      className={`ui-notice${className ? ` ${className}` : ""}`}
      data-tone={tone}
      data-blocking={blocking && tone === "error" ? "true" : undefined}
      data-testid={testId}
    />
  );
}
