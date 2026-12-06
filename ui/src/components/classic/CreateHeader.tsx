import { useEffect, useRef } from "react";
import { useI18n } from "../../i18n";
import { createText } from "../../i18n/uiCreate";
import { openLibrary } from "../../lib/navigate";
import { runLeaveGuarded } from "../../lib/leaveGuard";
import { ENABLE_NODE_MODE } from "../../lib/devMode";
import { openCreateWorkflow } from "../../store/openCreateWorkflow";
import { PageHeader } from "../shell/PageHeader";
import { Button } from "../ui";
import { useClassicReasons } from "../form/useFormRoute";
import { workflowReasonKeyOf } from "./workflowReason";

const TITLE_ID = "create-title";
const REASON_ID = "create-workflow-reason";

/**
 * The head of the create screen: its name (the rail's name for it), the way to the library, and "move to workflow", which is off while the form holds
 * something the workflow does not carry; the reason is said in words next to the button and the button points at it.
 */
export function CreateHeader({ compact }: { readonly compact: boolean }) {
  const { t, locale } = useI18n();
  const head = useRef<HTMLDivElement>(null);
  // A toast on a phone comes in from the top of this screen: the head says where it ends, so a toast never stands on the head's buttons (theme/toastHost.ts).
  useEffect(() => {
    const element = head.current;
    if (!element) return undefined;
    const root = document.documentElement;
    const publish = () => root.style.setProperty("--create-head-bottom", `${Math.round(element.getBoundingClientRect().bottom)}px`);
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(element);
    return () => { observer.disconnect(); root.style.removeProperty("--create-head-bottom"); };
  }, []);
  const reasonKey = workflowReasonKeyOf(useClassicReasons());
  const blocked = ENABLE_NODE_MODE && reasonKey !== null;
  return (
    <div ref={head} className="create-workspace__header">
      <PageHeader
        title={t("nav.create")}
        titleId={TITLE_ID}
        {...(compact ? {} : { description: createText(locale, "headerDescription") })}
        actions={<>
          {blocked && reasonKey ? <p id={REASON_ID} className="create-workspace__reason" role="status">{createText(locale, reasonKey)}</p> : null}
          {ENABLE_NODE_MODE ? <Button variant="secondary" size="md" className="create-workspace__action" disabled={blocked} {...(blocked ? { "aria-describedby": REASON_ID } : {})}
            onClick={() => void openCreateWorkflow()}>{t("createWorkspace.openWorkflow")}</Button> : null}
          <Button variant="secondary" size="md" className="create-workspace__action" onClick={() => void runLeaveGuarded(() => openLibrary("results"))}>{t("createWorkspace.history")}</Button>
        </>}
      />
    </div>
  );
}

export const CREATE_TITLE_ID = TITLE_ID;
