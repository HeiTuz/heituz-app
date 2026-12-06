import { DESKTOP_VIEWPORT, PHONE_VIEWPORT, type FormLanguageProbe } from "./_probe";

/**
 * The form-language probes of the agent screen (plan v2 V1, V2, F12 shard of bundle B6): the buttons of the result action row (the dictionary's
 * agent row, drawn with the astryx wrappers) are 32px with the control corner, and 44px on a phone. The row is under a result of a conversation,
 * which a hash alone does not show, so these are not run by `ui-form-language.spec.ts` (it opens a screen by its hash and has no conversation to
 * serve): `flow-agent-to-workflow.spec.ts` runs them on the stored conversation of `_agentFixture`. Same arrangement as B2b's dialog probes.
 */
export const probes: readonly FormLanguageProbe[] = [
  { id: "B6.result-action", hash: "#agent", viewport: DESKTOP_VIEWPORT, selector: ".agent-result-actions__action", count: "all", height: 32, radius: 10, astryx: true },
  { id: "B6.result-more", hash: "#agent", viewport: DESKTOP_VIEWPORT, selector: ".agent-result-actions__more", height: 32, radius: 10, astryx: true },
  { id: "B6.result-action-phone", hash: "#agent", viewport: PHONE_VIEWPORT, selector: ".agent-result-actions__action", count: "all", height: 44, astryx: true },
  { id: "B6.result-more-phone", hash: "#agent", viewport: PHONE_VIEWPORT, selector: ".agent-result-actions__more", height: 44, astryx: true },
];
