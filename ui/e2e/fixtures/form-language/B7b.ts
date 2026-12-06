import { DESKTOP_VIEWPORT, PHONE_VIEWPORT, type FormLanguageProbe } from "./_probe";

/**
 * The form-language probes of the workflow node (plan v2 V1, V2, F12 shard of bundle B7b): the footer's main action, its Branch button and its
 * "..." menu button are small astryx buttons, 28px with the control corner (44px on a phone: every button on a node is, workflow-node.css), and the
 * billing badge of the heading is astryx's. A node is not a screen of its own, so a probe also says which fixture node it is measured on (`node`),
 * and `ui-node-surface.spec.ts` runs these: the shared `ui-form-language.spec.ts` opens a screen by its hash and would find an empty canvas.
 * Do not add this shard to its list.
 */
export interface NodeProbe extends FormLanguageProbe {
  /** The fixture node the control is measured on: a finished one (regenerate, branch, menu) or an empty one (generate). */
  readonly node: "ready" | "empty";
}

export const probes: readonly NodeProbe[] = [
  { id: "B7b.regenerate", node: "ready", hash: "#node", viewport: DESKTOP_VIEWPORT, selector: ".image-node__regenerate", height: 28, radius: 10, astryx: true },
  { id: "B7b.generate", node: "empty", hash: "#node", viewport: DESKTOP_VIEWPORT, selector: ".image-node__generate", height: 28, radius: 10, astryx: true },
  { id: "B7b.branch", node: "ready", hash: "#node", viewport: DESKTOP_VIEWPORT, selector: ".image-node__branch", height: 28, radius: 10, astryx: true },
  { id: "B7b.more", node: "ready", hash: "#node", viewport: DESKTOP_VIEWPORT, selector: ".image-node__more", height: 28, width: 28, radius: 10, astryx: true },
  { id: "B7b.billing-badge", node: "ready", hash: "#node", viewport: DESKTOP_VIEWPORT, selector: ".image-node__billing", astryx: true },
  { id: "B7b.regenerate-phone", node: "ready", hash: "#node", viewport: PHONE_VIEWPORT, selector: ".image-node__regenerate", height: 44 },
  { id: "B7b.branch-phone", node: "ready", hash: "#node", viewport: PHONE_VIEWPORT, selector: ".image-node__branch", height: 44 },
  { id: "B7b.more-phone", node: "ready", hash: "#node", viewport: PHONE_VIEWPORT, selector: ".image-node__more", height: 44 },
];
