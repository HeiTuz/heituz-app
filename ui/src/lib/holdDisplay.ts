import { customerModelLabel, isManagedProvider } from "./customerDisplay";

/** The model as the user should read it on a notice: a managed service's model is named by what it is, not by its route. */
export const holdModelLabel = (provider: string, model: string): string => (isManagedProvider(provider) ? customerModelLabel(model) : model);

/** The time of a request for a line of text, in the user's language. */
export function holdTimeLabel(createdAt: number, locale: string): string {
  try {
    return new Date(createdAt).toLocaleString(locale, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  } catch {
    return new Date(createdAt).toISOString();
  }
}
