import type { NodeCommandCategory, NodeCommandDescriptor } from "../components/node-canvas/NodeCommandPalette";

/** How a generation node is paid for: the user's own account (ChatGPT, Grok), fal credits, the user's own KIE key, or the HeiTuz cloud account (signed in, no credits). */
export type NodeBilling = "subscription" | "fal" | "kie" | "cloud";

export const CATEGORY_ORDER: readonly NodeCommandCategory[] = ["input", "generate", "split", "transform", "output"];
export const BILLING_ORDER: readonly NodeBilling[] = ["subscription", "fal", "kie", "cloud"];

/** One heading of the node list. A generate node is grouped by its billing, so "Generate · Subscription", "Generate · fal", "Generate · KIE" and "Generate · Cloud" are separate groups. */
export interface NodeCommandGroup {
  id: string;
  category: NodeCommandCategory;
  billing?: NodeBilling;
  commands: NodeCommandDescriptor[];
}

/** The node list in heading order; a group with no node is left out, so "Generate · fal" shows only once a fal node exists. */
export function groupCommands(commands: readonly NodeCommandDescriptor[]): NodeCommandGroup[] {
  const groups: NodeCommandGroup[] = [];
  for (const category of CATEGORY_ORDER) {
    const inCategory = commands.filter((command) => command.category === category);
    if (category !== "generate") {
      if (inCategory.length) groups.push({ id: category, category, commands: inCategory });
      continue;
    }
    for (const billing of BILLING_ORDER) {
      const members = inCategory.filter((command) => command.billing === billing);
      if (members.length) groups.push({ id: `${category}-${billing}`, category, billing, commands: members });
    }
    const unbilled = inCategory.filter((command) => !command.billing);
    if (unbilled.length) groups.push({ id: category, category, commands: unbilled });
  }
  return groups;
}
