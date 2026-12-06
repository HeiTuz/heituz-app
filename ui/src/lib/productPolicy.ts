/**
 * What a customer (product) build may show. Everything here is a UI exposure rule only; model metadata, the lane catalog and the
 * server stay as they are. A development build (`IS_DEV_UI`) keeps every surface.
 *
 * Product policy:
 *  - The app sells its own credits (fal.ai is priced through the app) and lets the user's ChatGPT / Grok subscription generate
 *    images and Grok videos without app credits. A customer never connects to, or is billed directly by, an outbound generation service (Runway,
 *    Higgsfield, ...): those MCP providers are a development tool.
 *  - The inbound MCP server (Claude / Codex driving HeiTuz) is not touched by this file.
 *  - Grok subscription video is available to free app users with their own subscription.
 */

import { PRODUCT_BOUNDARY_PAGE } from "./productBoundaryPage";

const env = import.meta.env as { DEV?: boolean; VITE_IMGGEN2_DEV?: string } | undefined;
const DEV_BUILD = (Boolean(env?.DEV) || env?.VITE_IMGGEN2_DEV === "1") && !PRODUCT_BOUNDARY_PAGE;

/** Outbound MCP providers (the user's own connection to a generation service): list, connect, select, run. */
export function outboundMcpShown(devUi: boolean = DEV_BUILD): boolean {
  return devUi;
}

export function subscriptionVideoShown(_devUi: boolean = DEV_BUILD): boolean {
  return true;
}
