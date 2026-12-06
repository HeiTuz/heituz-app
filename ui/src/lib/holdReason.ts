type Translate = (key: string, vars?: Record<string, string | number>) => string;

/**
 * The ledger's reason code for a request in doubt, in words. A code the app does not know is still said in words, never shown raw.
 * The fal codes are the outcome-unknown ones of `lib/engine/classify.ts`: the connection or the wait ended (shared words), the
 * look-up or the download of an accepted request did not answer, the result is past its period at the service, or the service
 * ended the job with an error it did not name. None of these says the credits come back: that is the settlement's to say.
 */
export function holdReasonText(t: Translate, code: string | null): string {
  switch (code) {
    case "NETWORK_FAILED": case "KIE_SUBMISSION_UNKNOWN": case "PROVIDER_RECEIPT_LOST": case "PROVIDER_OUTCOME_UNKNOWN": case "RESPONSES_STREAM_ERROR": case "STREAM_PARSE_FAILED":
    case "FAL_SUBMISSION_UNKNOWN":
      return t("hold.reason.network");
    case "CANCELED_AFTER_SUBMIT": case "CANCEL_AFTER_RESULT": case "FAL_CANCELED_BY_REQUEST":
      return t("hold.reason.canceled");
    case "JOB_TRACKING_TIMEOUT": case "OAUTH_IMAGE_TIMEOUT": case "RESPONSES_IMAGE_TIMEOUT": case "FAL_LOCAL_WAIT_TIMEOUT":
      return t("hold.reason.timeout");
    case "ENGINE_RECOVERED": case "ENGINE_RUN_ABORTED": case "ENGINE_RESTARTED_DURING_SUBMISSION": case "ENGINE_RESTARTED_NOT_RECONCILABLE": case "RECOVERY_FAILED":
      return t("hold.reason.restarted");
    case "GROK_UPSTREAM_ERROR":
      return t("hold.reason.upstream");
    case "ENGINE_COMMIT_EVIDENCE_MISSING":
      return t("hold.reason.evidenceMissing");
    case "RESULT_PARTIAL": case "RESULT_COMMIT_FAILED":
      return t("hold.reason.stored");
    case "FAL_TASK_FAILED_OTHER":
      return t("hold.reason.falTaskFailed");
    case "FAL_RESULT_EXPIRED": case "FAL_RESULT_RECORD_EXPIRED":
      return t("hold.reason.falExpired");
    case "FAL_TASK_NOT_FOUND": case "FAL_LOOKUP_UNAUTHORIZED": case "FAL_LOOKUP_UNAVAILABLE": case "FAL_LOOKUP_URL_UNAVAILABLE":
    case "FAL_DOWNLOAD_FAILED": case "FAL_URL_REJECTED": case "FAL_STATUS_INVALID": case "FAL_RESULT_INVALID": case "FAL_RESULT_NO_IMAGE":
    case "FAL_RECEIPT_MISSING":
      return t("hold.reason.falLookup");
    default:
      return t("hold.reason.other");
  }
}
