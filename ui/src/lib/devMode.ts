import { PRODUCT_BOUNDARY_PAGE } from "./productBoundaryPage";
// Centralized runtime gates. Node mode is now a product feature in packaged
// builds; set VITE_IMGGEN2_NODE_MODE=0 only when a release must hide it.
export const IS_DEV_UI =
  (import.meta.env.DEV || import.meta.env.VITE_IMGGEN2_DEV === "1") && !PRODUCT_BOUNDARY_PAGE;

export const ENABLE_NODE_MODE = import.meta.env.VITE_IMGGEN2_NODE_MODE !== "0";

// Agent mode is a product feature in packaged builds; set
// VITE_IMGGEN2_AGENT_MODE=0 only when a release must hide it.
export const ENABLE_AGENT_MODE = import.meta.env.VITE_IMGGEN2_AGENT_MODE !== "0";
