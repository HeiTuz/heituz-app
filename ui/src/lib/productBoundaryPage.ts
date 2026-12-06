export const PRODUCT_BOUNDARY_META = "imggen2-boundary";

// Read once at load; it only narrows a development bundle to the product screens, never widens.
export const PRODUCT_BOUNDARY_PAGE: boolean =
  typeof document !== "undefined" && document.querySelector(`meta[name="${PRODUCT_BOUNDARY_META}"]`)?.getAttribute("content") === "product";
