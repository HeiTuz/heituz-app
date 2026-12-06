import { SUPPORTED_LOCALES } from "../../i18n/locale";
import { translate } from "../../i18n/translate";
import { isLocalPendingTurn, isLocalTurn } from "./agentLocalTurns";
import type { AgentTurn } from "./agentTypes";

const TITLE_MAX_CHARS = 28;

/**
 * The placeholder names an untouched conversation can carry: today's ("agent.newSession") and the one the app gave before this
 * screen called them conversations ("agent.newSessionLegacy", kept in the dictionaries only so stored conversations still count
 * as "not named yet"). Every language is checked, since the name was stored in whichever one was active at the time.
 */
const DEFAULT_TITLE_KEYS = ["agent.newSession", "agent.newSessionLegacy"];

/** True while the conversation still has the placeholder name it was created with. */
export function isDefaultConversationTitle(title: string): boolean {
  const trimmed = title.trim();
  if (!trimmed) return true;
  return SUPPORTED_LOCALES.some((locale) => DEFAULT_TITLE_KEYS.some((key) => translate(locale, key) === trimmed));
}

/**
 * Whether the request about to be sent is the one that names the conversation: the server holds no request of the user's yet
 * and none is on its way. What a failed send left behind (its local turns) does not count, or that conversation would never be
 * named; a send still waiting for its answer does, or two quick requests would both rename it.
 */
export function shouldNameConversation(turns: readonly AgentTurn[], title: string): boolean {
  if (!isDefaultConversationTitle(title)) return false;
  return !turns.some((turn) => isLocalPendingTurn(turn) || (turn.role === "user" && !isLocalTurn(turn)));
}

/** The opening of the first request, on one line, short enough for a list row. */
export function conversationTitleFromRequest(text: string): string {
  const chars = Array.from(text.replace(/\s+/g, " ").trim());
  if (chars.length <= TITLE_MAX_CHARS) return chars.join("");
  return `${chars.slice(0, TITLE_MAX_CHARS).join("").trimEnd()}…`;
}
