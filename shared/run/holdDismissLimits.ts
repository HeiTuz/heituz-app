/** How many attempts one request to remove from the list of things to check may name. A constant of its own (no schema library), so the app can check it before it asks. */
export const HOLD_DISMISS_MAX_ATTEMPTS = 200;

/** Maximum confirmed set, including siblings and earlier attempts the server adds. */
export const HOLD_DISMISS_MAX_CLOSURE = 400;
