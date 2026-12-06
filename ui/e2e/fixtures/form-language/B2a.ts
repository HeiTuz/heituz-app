import type { FormLanguageProbe } from "./_probe";

/**
 * The form-language probes of the feedback surfaces (plan v2 V1, V2, F12 shard of bundle B2a). None of what B2a draws is on a screen at load: a toast,
 * an error card, the connection band, the "needs a check" notice and the render-error card each appear after an event (a finished or refused run, a lost
 * connection, a request in doubt, a throw while drawing), and a probe needs a control that is on the hash route it opens. So the shard has no probe, and
 * says where each control is measured instead (`deferred`):
 * - the toast's buttons and close button on the error card, 44px (`.toast--card`): `ui/e2e/ui-feedback.spec.ts`, "the card's buttons and its close button are 44px tall".
 * - the connection band's "reconnect" is a primary `ui/Button` (32px) inside a blocking `Notice`: tests/connection-status-banner.test.ts (the band's markup) and the capture of the band.
 * - the render-error card's retry and reload are `ui/Button`s in an `EmptyState`: tests/render-boundary.test.ts.
 */
export const probes: readonly FormLanguageProbe[] = [];

export const deferred: readonly { readonly control: string; readonly checkedIn: string }[] = [
  { control: "toast button, secondary button, close button (error card)", checkedIn: "ui/e2e/ui-feedback.spec.ts" },
  { control: "connection band: reconnect (primary Button in a blocking Notice)", checkedIn: "tests/connection-status-banner.test.ts (markup) and the B2a capture of the band" },
  { control: "render-error card: retry, reload (Button in an EmptyState)", checkedIn: "tests/render-boundary.test.ts" },
];
