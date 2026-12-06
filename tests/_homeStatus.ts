import type { AccountId } from "../ui/src/lib/accountConnection.ts";
import type { AccountStatus } from "../ui/src/lib/accountStatus.ts";

/** What a sign-in answer says, as the account status the home card judges by: the test hands a connection and gets the image account state it stands for. */
type Connection = { readonly state: string; readonly lanes?: readonly string[] };

const ID_OF: Readonly<Record<string, AccountId>> = { Codex: "chatgpt", ChatGPT: "chatgpt", Grok: "grok" };

export function statusOfConnection(connection: Connection): Pick<AccountStatus, "image"> {
  if (connection.state === "connected") {
    const connected = (connection.lanes ?? []).map((lane) => ID_OF[lane]).filter((id): id is AccountId => id !== undefined);
    return { image: { state: "connected", connected, signedOut: false } };
  }
  if (connection.state === "unknown") return { image: { state: "checking", connected: [], signedOut: false } };
  return { image: { state: "notConnected", connected: [], signedOut: true } };
}
