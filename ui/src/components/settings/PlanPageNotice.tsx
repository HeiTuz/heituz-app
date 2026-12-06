import { useState } from "react";
import type { PlanPageResult } from "../../lib/planPageOpen";
import { Button } from "../ui";

type Translate = (key: string, vars?: Record<string, string | number>) => string;

function noticeText(result: Exclude<PlanPageResult, { kind: "opened" }>, t: Translate): string {
  if (result.kind === "unconfirmed") return t("credits.pageMaybe");
  return result.url ? t("credits.pageNotOpened") : t("credits.pageFailed");
}

/**
 * The line under a payment button when the page may not have opened. A sure failure says so; an unconfirmed open only says what to do
 * if nothing opened. Both show the https address with a copy button for pasting it into a browser.
 */
export function PlanPageNotice({ result, t }: { result: PlanPageResult; t: Translate }) {
  const [copy, setCopy] = useState<"idle" | "done" | "error">("idle");
  if (result.kind === "opened") return null;
  const url = result.url;
  const copyAddress = () => {
    if (!url) return;
    navigator.clipboard.writeText(url).then(() => setCopy("done"), () => setCopy("error"));
  };
  return (
    <div role="status" className="credit-plan__open-notice" data-plan-open={result.kind}>
      <p className={result.kind === "failed" ? "credit-plan__error" : undefined}>{noticeText(result, t)}</p>
      {url ? (
        <>
          <code className="credit-plan__address">{url}</code>
          <Button variant="secondary" size="md" className="settings-btn" onClick={copyAddress}>{t("credits.copyAddress")}</Button>
          {copy === "done" ? <small>{t("credits.addressCopied")}</small> : null}
          {copy === "error" ? <small className="credit-plan__error">{t("credits.copyFailed")}</small> : null}
        </>
      ) : null}
    </div>
  );
}

