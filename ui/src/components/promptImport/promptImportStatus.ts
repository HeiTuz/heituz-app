/** The busy flag and the error line the dialog shares: each import step sets them, the dialog shows them. */
export type PromptImportStatus = {
  setBusy: (busy: boolean) => void;
  setError: (error: string | null) => void;
};

/** One step with its flag up and the error line cleared; a thrown error becomes the line (its message, or `fallback`), and the flag always comes down. */
export async function runImportStep(
  setFlag: (on: boolean) => void,
  setError: (error: string | null) => void,
  fallback: string,
  work: () => Promise<void>,
): Promise<void> {
  setFlag(true);
  setError(null);
  try {
    await work();
  } catch (err) {
    setError(err instanceof Error ? err.message : fallback);
  } finally {
    setFlag(false);
  }
}
