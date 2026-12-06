export const DEFAULT_PUBLIC_CLOUD_URL = 'https://heituz-cloud.203.0.113.10.sslip.io';

export type LegalPageKind = 'privacy' | 'terms' | 'account-deletion';

export function legalUrlFor(
  baseUrl: string,
  kind: LegalPageKind,
  locale: 'en' | 'ko' | 'ja' | 'es' | 'ar' = 'ko',
): string {
  const origin = baseUrl.trim() || DEFAULT_PUBLIC_CLOUD_URL;
  const lang = locale === 'ko' ? 'ko' : 'en';
  return `${origin.replace(/\/+$/, '')}/legal/${kind}?lang=${lang}`;
}
