export type EmailAuthValidationError =
  | 'EMAIL_INVALID'
  | 'PASSWORD_TOO_SHORT'
  | 'DISPLAY_NAME_REQUIRED';

export type EmailAuthValidationResult =
  | { readonly ok: true; readonly email: string; readonly password: string; readonly displayName: string }
  | { readonly ok: false; readonly code: EmailAuthValidationError };

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateEmailAuthInput(input: {
  readonly mode: 'login' | 'register';
  readonly email: string;
  readonly password: string;
  readonly displayName?: string;
}): EmailAuthValidationResult {
  const email = input.email.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(email) || email.length > 254) {
    return { ok: false, code: 'EMAIL_INVALID' };
  }
  const minPw = input.mode === 'register' ? 8 : 1;
  if (input.password.length < minPw || input.password.length > 128) {
    return { ok: false, code: 'PASSWORD_TOO_SHORT' };
  }
  const displayName = (input.displayName ?? '').trim();
  if (input.mode === 'register' && (displayName.length === 0 || displayName.length > 60)) {
    return { ok: false, code: 'DISPLAY_NAME_REQUIRED' };
  }
  return { ok: true, email, password: input.password, displayName };
}
