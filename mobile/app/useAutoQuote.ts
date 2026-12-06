import { useEffect, useRef, useState } from 'react';
import { formatCloudError, isQuoteFresh } from './cloudFlowFormat';
import { useLocale } from './i18n';
import type { LocalQuote } from './localCloud';

type QuoteEntry = { key: string; value: LocalQuote };
type ErrorEntry = { key: string; message: string };
type PendingEntry = { key: string; promise: Promise<LocalQuote> };

type QuoteRefs = {
  quoted: { current: QuoteEntry | null };
  fetch: { current: () => Promise<LocalQuote> };
  onSessionExpired: { current: (() => void) | undefined };
  seq: { current: number };
  inFlight: { current: PendingEntry | null };
  alive: { current: boolean };
};

function useAutoQuoteEffect(
  key: string,
  enabled: boolean,
  fallbackError: string,
  refs: QuoteRefs,
  setQuoted: (value: QuoteEntry | null) => void,
  setError: (updater: (current: ErrorEntry | null) => ErrorEntry | null) => void,
  setLoadingKey: (updater: (current: string | null) => string | null) => void,
) {
  useEffect(() => {
    if (!enabled) return;
    if (refs.quoted.current?.key === key && isQuoteFresh(refs.quoted.current.value.quote)) return;
    const mySeq = ++refs.seq.current;
    let canceled = false;
    setLoadingKey(() => key);
    setError(current => current?.key === key ? null : current);
    const promise = refs.fetch.current();
    refs.inFlight.current = { key, promise };
    void promise.then((value) => {
      if (refs.inFlight.current?.promise === promise) refs.inFlight.current = null;
      if (canceled || !refs.alive.current || refs.seq.current !== mySeq) return;
      setQuoted({ key, value });
      setLoadingKey(current => current === key ? null : current);
    }, (cause) => {
      if (refs.inFlight.current?.promise === promise) refs.inFlight.current = null;
      if (canceled || !refs.alive.current || refs.seq.current !== mySeq) return;
      setLoadingKey(current => current === key ? null : current);
      const raw = cause instanceof Error ? cause.message : fallbackError;
      if (raw === 'CLOUD_SESSION_REQUIRED' && refs.onSessionExpired.current) {
        refs.onSessionExpired.current();
        return;
      }
      setError(() => ({ key, message: raw }));
    });
    return () => {
      canceled = true;
      if (refs.seq.current === mySeq) refs.seq.current += 1;
      setLoadingKey(current => current === key ? null : current);
    };
  }, [key, enabled, fallbackError, refs, setQuoted, setError, setLoadingKey]);
}

async function resolveFreshAutoQuote(
  key: string,
  fallbackError: string,
  refs: QuoteRefs,
  setQuoted: (value: QuoteEntry | null) => void,
  setError: (updater: (current: ErrorEntry | null) => ErrorEntry | null) => void,
  setStarting: (value: boolean) => void,
): Promise<LocalQuote | null> {
  const existing = refs.quoted.current;
  if (existing?.key === key && isQuoteFresh(existing.value.quote)) return existing.value;
  setStarting(true);
  setError(current => current?.key === key ? null : current);
  try {
    const pending = refs.inFlight.current?.key === key ? refs.inFlight.current.promise : null;
    const candidate = pending ? await pending.catch(() => null) : null;
    const fresh = candidate && isQuoteFresh(candidate.quote) ? candidate : await refs.fetch.current();
    refs.seq.current += 1;
    if (refs.alive.current) setQuoted({ key, value: fresh });
    return fresh;
  } catch (cause) {
    if (refs.alive.current) {
      const raw = cause instanceof Error ? cause.message : fallbackError;
      if (raw === 'CLOUD_SESSION_REQUIRED' && refs.onSessionExpired.current) {
        refs.onSessionExpired.current();
        return null;
      }
      setError(() => ({ key, message: raw }));
    }
    return null;
  } finally {
    if (refs.alive.current) setStarting(false);
  }
}

export function useAutoQuote(
  key: string,
  enabled: boolean,
  fetchQuote: () => Promise<LocalQuote>,
  fallbackError: string,
  onSessionExpired?: () => void,
) {
  const { locale } = useLocale();
  const [quoted, setQuoted] = useState<QuoteEntry | null>(null);
  const [error, setError] = useState<ErrorEntry | null>(null);
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const refs = useRef<QuoteRefs>({
    quoted: { current: null },
    fetch: { current: fetchQuote },
    onSessionExpired: { current: onSessionExpired },
    seq: { current: 0 },
    inFlight: { current: null },
    alive: { current: true },
  }).current;
  refs.quoted.current = quoted;
  refs.fetch.current = fetchQuote;
  refs.onSessionExpired.current = onSessionExpired;
  useEffect(() => {
    refs.alive.current = true;
    return () => { refs.alive.current = false; };
  }, [refs]);
  useAutoQuoteEffect(key, enabled, fallbackError, refs, setQuoted, setError, setLoadingKey);

  return {
    quote: quoted?.key === key ? quoted.value : null,
    error: error?.key === key ? formatCloudError(error.message, locale) : '',
    loading: loadingKey === key,
    starting,
    ensureFresh: () => resolveFreshAutoQuote(key, fallbackError, refs, setQuoted, setError, setStarting),
    clear: () => { refs.seq.current += 1; setQuoted(null); setError(null); },
  };
}
