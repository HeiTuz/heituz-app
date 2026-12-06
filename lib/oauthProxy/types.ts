// Shared loose types for the oauthProxy module split.
//
// Behavior parity with the pre-split lib/oauthProxy.ts is the priority during
// Phase 3; strict cleanup is deferred to later phases. Nothing imports the
// aliases below yet, so they stay opaque (`unknown`) until a caller narrows them.

export type ImageOptions = unknown;
export type OAuthCtx = unknown;
export type Reference = unknown;
