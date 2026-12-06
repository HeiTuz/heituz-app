import type { UIMode } from "../types";
import { ENABLE_AGENT_MODE, ENABLE_NODE_MODE } from "./devMode";

/**
 * The screen a stored mode really shows. A mode that is switched off in this build, or one this build does not know, is the
 * create screen. Every component that branches on the mode reads it through here, so a new screen is added in one place.
 */
export function normalizeUIMode(mode: UIMode): UIMode {
  switch (mode) {
    case "agent": return ENABLE_AGENT_MODE ? "agent" : "classic";
    case "node": return ENABLE_NODE_MODE ? "node" : "classic";
    case "home":
    case "library":
    case "asset-gen":
    case "photo-edit":
    case "styles":
      return mode;
    default: return "classic";
  }
}
