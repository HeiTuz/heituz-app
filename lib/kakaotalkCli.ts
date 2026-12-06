import { execFile } from "node:child_process";
import { delimiter } from "node:path";
import { z } from "zod";
import { locateCli } from "./userCli/locate.js";
import { userSearchPathSync } from "./userCli/searchPath.js";

export const kakaoId = z.string().regex(/^\d+$/);
const authorId = z.union([kakaoId, z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).transform(String)]);
export const kakaoMessages = z.array(z.object({
  log_id: kakaoId, author_id: authorId, type: z.number().int(), message: z.string(),
}));
export const kakaoChats = z.array(z.object({
  chat_id: kakaoId, type: z.union([z.string(), z.number()]).transform(String),
  title: z.string().nullable(), display_name: z.string().nullable(),
}));
export type KakaoMessage = z.infer<typeof kakaoMessages>[number];
export type KakaoExecutor = (args: readonly string[], signal: AbortSignal) => Promise<unknown>;

const KAKAO_BINARY = "agent-kakaotalk";

export class KakaoError extends Error {
  constructor(readonly code: string) { super(code); }
}

let cachedBinary: string | null = null;

/** A GUI launch has no shell PATH, so the userCli search (login PATH plus well-known install dirs) finds the CLI. */
function locatedBinary(): string | null {
  const located = locateCli(KAKAO_BINARY, userSearchPathSync());
  return located.kind === "found" ? located.path : null;
}

/** Only what the CLI itself needs: inherited provider keys and other secrets never reach it. */
function allowedEnv(): NodeJS.ProcessEnv {
  const entries: Array<[string, string]> = [["PATH", userSearchPathSync().join(delimiter)]];
  if (process.env.HOME) entries.push(["HOME", process.env.HOME]);
  if (process.env.TMPDIR) entries.push(["TMPDIR", process.env.TMPDIR]);
  entries.push(["LANG", process.env.LANG ?? "en_US.UTF-8"]);
  return Object.fromEntries(entries);
}

/** Captured subprocess output is deliberately never included in errors or logs. */
export function createKakaoExecutor(binary: string = KAKAO_BINARY): KakaoExecutor {
  const explicit = binary === KAKAO_BINARY ? null : binary;
  return async (args, signal) => {
    const executable = explicit ?? cachedBinary ?? (cachedBinary = locatedBinary());
    if (!executable) throw new KakaoError("NOT_INSTALLED");
    return await new Promise<unknown>((resolve, reject) => {
      execFile(executable, [...args], { signal, timeout: 30_000, maxBuffer: 2_000_000, windowsHide: true, env: allowedEnv() }, (error, stdout, stderr) => {
        if (error) {
          const code = failureCode(error, args, stdout, stderr);
          reject(new KakaoError(code));
          return;
        }
        try { resolve(JSON.parse(stdout)); }
        catch { reject(new KakaoError("INVALID_CLI_JSON")); }
      });
    });
  };
}

/** Failures are an {error} JSON on stdout (status, missing credentials) or stderr (handleError); warnings beside success stay on stderr. */
function failureCode(error: { code?: string | number | null }, args: readonly string[], stdout: string, stderr: string): string {
  if (error.code === "ENOENT") { cachedBinary = null; return "NOT_INSTALLED"; }
  const message = [stdout, stderr].map(errorText).find(Boolean);
  if (message?.includes("invalid access token")) return "NOT_AUTHENTICATED";
  if (args[0] === "auth" && message !== undefined) return "NOT_AUTHENTICATED";
  if (message?.includes("No KakaoTalk credentials found") ||
    message?.includes('not found. Run "agent-kakaotalk auth list"')) return "NOT_AUTHENTICATED";
  return "CLI_FAILED";
}

function errorText(raw: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    const errorField = parsed && typeof parsed === "object" && "error" in parsed ? parsed.error : undefined;
    return typeof errorField === "string" ? errorField : undefined;
  }
  catch { return undefined; }
}

export class KakaoCli {
  constructor(private readonly execute: KakaoExecutor = createKakaoExecutor()) {}
  async auth(signal: AbortSignal) {
    return z.object({ account_id: z.string().min(1), user_id: authorId }).parse(await this.execute(["auth", "status"], signal));
  }
  async whoami(account: string, signal: AbortSignal) {
    return z.object({ user_id: authorId }).parse(await this.execute(["whoami", "--account", account], signal));
  }
  async chats(account: string, signal: AbortSignal) {
    return kakaoChats.parse(await this.execute(["chat", "list", "--resolve-titles", "--all", "--account", account], signal));
  }
  async messages(target: { chatId: string; accountId: string; cursor?: string }, signal: AbortSignal) {
    const args = ["message", "list", target.chatId, "--account", target.accountId, "-n", "50"];
    if (target.cursor !== undefined) args.push("--from", target.cursor);
    return kakaoMessages.parse(await this.execute(args, signal));
  }
  async send(target: { chatId: string; accountId: string; text: string }, signal: AbortSignal) {
    const receipt = z.object({ success: z.literal(true), chat_id: kakaoId, log_id: kakaoId });
    const result = receipt.parse(await this.execute([
      "message", "send", target.chatId, target.text, "--account", target.accountId,
    ], signal));
    if (result.chat_id !== target.chatId) throw new KakaoError("SEND_UNCONFIRMED");
  }
  async upload(target: { chatId: string; accountId: string; file: string }, signal: AbortSignal) {
    const result = z.object({ success: z.literal(true), chat_id: kakaoId, log_id: kakaoId }).parse(await this.execute([
      "message", "upload", target.chatId, target.file, "--account", target.accountId,
    ], signal));
    if (result.chat_id !== target.chatId) throw new KakaoError("SEND_UNCONFIRMED");
  }
}
