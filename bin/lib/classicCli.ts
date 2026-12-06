import { classicRequestKey, type ClassicSurface } from "../../lib/engine/classic/intent.js";
import { newRequestNonce } from "../../lib/engine/requestIdentity.js";
import { die } from "./output.js";

/**
 * Who a classic CLI request is. The same command is the same request: its id comes from what was asked for (surface,
 * prompt, options, the digests of the images, how many), so running it again finds the earlier run in the ledger instead of
 * making - and paying for - another. `--new` asks for a new request (the id gets a nonce); a new request beside an attempt
 * in doubt is refused by the server unless `--supersede` names the attempts, which accepts one more billed call each.
 */

export interface ClassicIdentityFlags {
  readonly new?: unknown;
  readonly supersede?: unknown;
}

export interface ClassicIdentity {
  readonly requestId: string;
  readonly supersedes: string[];
  readonly fresh: boolean;
}

export function classicIdentity(surface: ClassicSurface, body: Record<string, unknown>, count: number, flags: ClassicIdentityFlags): ClassicIdentity {
  const fresh = Boolean(flags.new);
  const supersedes = typeof flags.supersede === "string" ? flags.supersede.split(",").map((id) => id.trim()).filter(Boolean) : [];
  if (supersedes.length > 0 && !fresh) die(2, "--supersede needs --new: an identical repeat of the command never sends anything new");
  const key = classicRequestKey(surface, body, count);
  return { requestId: fresh ? `${key}-n${newRequestNonce()}` : key, supersedes, fresh };
}

/** The flags every classic command takes for this. */
export const CLASSIC_IDENTITY_FLAGS = {
  new: { type: "boolean" },
  supersede: { type: "string" },
} as const;

export const CLASSIC_IDENTITY_HELP = `
  Running the same command again is the same request: it reports the earlier run (and its stored result) and never
  bills again. --new asks for a new request. If an earlier attempt's outcome is unknown the server refuses --new
  unless --supersede <attemptId[,attemptId...]> names it (one more billed call each is then accepted). When the
  outcome of a sent request is unknown the exit code is 9: check it with "heituz run status <request id>".
    --new                   Generate again as a new request instead of reporting the earlier identical one
    --supersede <attemptIds> With --new: accept one more billed call although those earlier attempts may have been billed
`;
