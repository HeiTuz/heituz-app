/**
 * Why an account login (ChatGPT, Grok) ended without a connected account, as a code the screen can say in the user's language.
 * The login flows (lib/chatgptLogin.ts, lib/xaiDeviceLogin.ts) fail with plain English messages written for logs; this reads them
 * once, at the route, so the UI never prints one and never has to guess.
 *
 * MUST stay a leaf module: it reads a message and nothing else.
 */
export type LoginErrorCode =
  | "LOGIN_PORT_BUSY"          // the browser login's callback port is held by another login (another app's Codex login, a second window)
  | "LOGIN_DEVICE_DISABLED"    // the account has device-code login switched off
  | "LOGIN_EXPIRED"            // the code or the page was not approved in time
  | "LOGIN_DENIED"             // the account owner said no, or the service refused the grant
  | "LOGIN_CANCELED"           // the user (or a newer login) ended it
  | "LOGIN_NETWORK"            // the account service could not be reached
  | "LOGIN_SERVICE_UNAVAILABLE"// the account service answered with a server error
  | "LOGIN_FAILED";            // anything else

const RULES: ReadonlyArray<readonly [RegExp, LoginErrorCode]> = [
  [/port \d+ is busy|EADDRINUSE/i, "LOGIN_PORT_BUSY"],
  [/device code login may be disabled|device authorization request failed: HTTP 404/i, "LOGIN_DEVICE_DISABLED"],
  [/superseded|cancel+ed|aborted/i, "LOGIN_CANCELED"],
  [/expired before it was approved|timed out|\bexpired\b|expired_token/i, "LOGIN_EXPIRED"],
  [/not approved|access_denied|authorization_declined|\binvalid_grant\b|\bdenied\b/i, "LOGIN_DENIED"],
  [/HTTP 5\d\d|\b5\d\d\b.*(?:failing|kept failing)|kept failing/i, "LOGIN_SERVICE_UNAVAILABLE"],
  [/fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|network|getaddrinfo|socket/i, "LOGIN_NETWORK"],
];

export function loginErrorCode(error: unknown): LoginErrorCode {
  const message = error instanceof Error ? `${error.message} ${(error.cause as { code?: string } | undefined)?.code ?? ""}` : String(error ?? "");
  for (const [pattern, code] of RULES) if (pattern.test(message)) return code;
  return "LOGIN_FAILED";
}
