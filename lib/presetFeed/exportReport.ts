import type { ExportSummary } from "./exportThreads.js";

/** The identity check: counts by severity, then every finding with its quote. */
export function identityLines(identity: ExportSummary["identity"]): string[] {
  const findings = identity.prompts.flatMap((entry) => entry.findings.map((finding) => ({ id: entry.id, ...finding })));
  const count = (severity: string): number => findings.filter((finding) => finding.severity === severity).length;
  return [
    `identity check (${identity.mode === "exclude" ? "high leaves the run out" : "report only"}): ${identity.prompts.length} prompts, high ${count("high")}, medium ${count("medium")}, suspect ${count("suspect")}`,
    ...findings.map((finding) => `  ${finding.id}: ${finding.code}/${finding.severity} "${finding.quote}"`),
  ];
}

/** The text the export command prints: what went in, what was left out and why, and what happened to the thumbnails. */
export function formatExportReport(summary: ExportSummary, outDir: string): string {
  const lines = [
    `feed ${summary.feedVersion} (${summary.generatedAt}) in ${outDir}${summary.feedWritten ? "" : " [unchanged]"}`,
    `included ${summary.included.length}: ${summary.included.join(", ") || "-"}`,
    `excluded ${summary.excluded.length}`,
    ...summary.excluded.map((entry) => `  ${entry.id}: ${entry.reason}${entry.detail ? ` (${entry.detail})` : ""}`),
    `prompts with sentences taken out ${summary.stripped.length}`,
    ...summary.stripped.map((entry) => `  ${entry.id}: ${entry.reasons.join(", ")}`),
    ...(summary.overrides ? [
      `overrides applied: ${summary.overrides.prompts} prompts, ${summary.overrides.covers} covers`,
      `unmatched override IDs ${summary.overrides.unmatchedIds.length}: ${summary.overrides.unmatchedIds.join(", ") || "-"}`,
    ] : []),
    ...identityLines(summary.identity),
    `broken sentences suspected (깨진 문장 의심) ${summary.broken.length}`,
    ...summary.broken.flatMap((entry) => entry.quotes.map((quote) => `  ${entry.id}: "${quote}"`)),
    `thumbnails written ${summary.thumbs.written}, reused ${summary.thumbs.reused}, removed ${summary.thumbs.removed}`,
  ];
  return lines.join("\n");
}
