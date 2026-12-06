const HINTS: Record<string, string> = {
  SERVER_UNREACHABLE: "Start `heituz serve`, or pass `--server <url>`.",
  APIKEY_DISABLED: "API-key generation is supported in current builds; switch providers or update the configured API key.",
  IMAGE_MODEL_UNSUPPORTED:
    "This model is visible but cannot generate images here. Use gpt-6.2-sol, gpt-6.1-terra, gpt-6.1-sol, gpt-6-luna, gpt-6-sol, or gpt-6-astra.",
  INVALID_IMAGE_MODEL: "GPT OAuth: gpt-6.2-sol, gpt-6.1-terra, gpt-6.1-sol, gpt-6-luna, gpt-6-sol, gpt-6-astra. OpenAI API: see `heituz models --lane api`.",
  OAUTH_UNAVAILABLE: "GPT OAuth is unavailable. Check `heituz doctor` and `heituz gpt status`.",
  NETWORK_FAILED: "Network/proxy failed. This is not a moderation refusal.",
  SAFETY_REFUSAL: "The image backend refused this generation.",
  MODERATION_REFUSED: "The prompt or image was rejected by moderation.",
  AUTH_CHATGPT_EXPIRED: "Log in again with `heituz gpt login`, or in the app under Settings > Account.",
  AUTH_CHATGPT_REQUIRED: "No ChatGPT account is connected. Run `heituz gpt login`, or connect it in the app under Settings > Account.",
  OAUTH_RATE_LIMITED: "The connected ChatGPT account has hit its usage limit or is sending too fast. Wait for the limit to clear; nothing was billed.",
  REF_TOO_LARGE: "Reference image is too large. Resize/compress it and retry.",
  REF_NOT_BASE64: "Reference payload is invalid. Use a normal PNG/JPEG/WebP file.",
};

export function hintForErrorCode(code: string | null | undefined): string | null {
  return code ? HINTS[code] || null : null;
}

export function formatErrorWithHint(message: string, code: string | null | undefined): string {
  const hint = hintForErrorCode(code);
  return hint ? `${message}\nHint: ${hint}` : message;
}
