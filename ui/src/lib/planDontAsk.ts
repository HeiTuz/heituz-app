/**
 * "Don't ask again for this setup while the app is open". The memory is the app process's own: a reload forgets it, and so
 * does closing the app. A key is only given for a single, priced, subscription image plan (`planDialogModel`), and it names
 * the lanes and models that run, so changing the setup (MPW on or off, another model) asks again.
 */

const remembered = new Set<string>();

export const isDontAsked = (key: string | null): boolean => key !== null && remembered.has(key);

export function rememberDontAsk(key: string): void {
  remembered.add(key);
}

export function forgetDontAskForTests(): void {
  remembered.clear();
}
