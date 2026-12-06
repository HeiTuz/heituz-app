import type { KakaoTalkStatus, KakaoTalkChat } from "../shared/kakaotalk.js";
import { KakaoCli, KakaoError, type KakaoMessage } from "./kakaotalkCli.js";
import { KakaoStore, type KakaoState, type KakaoBinding } from "./kakaotalkStore.js";
import type { KakaoAgent } from "./kakaotalkAgent.js";

export class KakaoBridge {
  private state: KakaoState = { enabled: false, binding: null };
  private phase: KakaoTalkStatus["status"] = "disconnected";
  private error: string | null = null;
  private busy = false;
  private stopped = false;
  private controller = new AbortController();
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly store: KakaoStore, private readonly cli: KakaoCli, private readonly agent: KakaoAgent) {
    try { this.state = store.load(); }
    catch { this.phase = "error"; this.error = "INVALID_SETTINGS"; }
  }

  status(): KakaoTalkStatus {
    return { status: this.phase, enabled: this.state.enabled, chatId: this.state.binding?.chatId ?? null,
      sessionId: this.state.binding?.sessionId ?? null, error: this.error };
  }

  async inspect(): Promise<KakaoTalkStatus> {
    if (this.state.enabled || this.busy || this.stopped) return this.status();
    try { await this.cli.auth(AbortSignal.timeout(30_000)); this.phase = "disconnected"; this.error = null; }
    catch (error) { this.fail(error); }
    return this.status();
  }

  async chats(): Promise<KakaoTalkChat[]> {
    const signal = AbortSignal.timeout(30_000);
    const auth = await this.cli.auth(signal);
    const chats = await this.cli.chats(auth.account_id, signal);
    return chats.map(chat => ({ id: chat.chat_id, name: chat.title || chat.display_name || chat.chat_id, type: chat.type }));
  }

  async connect(chatId: string, sessionId?: string): Promise<KakaoTalkStatus> {
    if (this.busy || this.stopped) throw new KakaoError("BUSY");
    this.busy = true;
    this.controller = new AbortController();
    try {
      this.state = { ...this.state, enabled: false };
      this.store.save(this.state);
      const signal = this.controller.signal;
      const auth = await this.cli.auth(signal);
      const owner = await this.cli.whoami(auth.account_id, signal);
      if (owner.user_id !== auth.user_id) throw new KakaoError("ACCOUNT_MISMATCH");
      const chats = await this.cli.chats(auth.account_id, signal);
      if (!chats.some(chat => chat.chat_id === chatId)) throw new KakaoError("CHAT_NOT_FOUND");
      const messages = await this.cli.messages({ chatId, accountId: auth.account_id }, signal);
      signal.throwIfAborted();
      const binding = { chatId, accountId: auth.account_id, ownerId: owner.user_id,
        sessionId: this.agent.session(sessionId), cursor: latest(messages), pending: [] };
      this.store.save({ enabled: true, binding });
      this.state = { enabled: true, binding };
      this.phase = "connected";
      this.error = null;
    } catch (error) { if (!this.controller.signal.aborted) this.fail(error); }
    finally { this.busy = false; }
    return this.status();
  }

  disconnect(): KakaoTalkStatus {
    this.controller.abort();
    this.state = { ...this.state, enabled: false };
    this.store.save(this.state);
    this.phase = "disconnected";
    this.error = null;
    return this.status();
  }

  start(intervalMs = 5_000) {
    if (this.timer || this.stopped) return;
    this.timer = setInterval(() => { void this.tick(); }, intervalMs);
    this.timer.unref();
    void this.tick();
  }

  stop() {
    this.stopped = true;
    clearInterval(this.timer);
    this.timer = undefined;
    this.controller.abort();
    this.phase = "disconnected";
  }

  async tick(): Promise<void> {
    const binding = this.state.binding;
    if (this.busy || this.stopped || !this.state.enabled || !binding) return;
    this.busy = true;
    try {
      const owner = await this.cli.whoami(binding.accountId, this.controller.signal);
      if (owner.user_id !== binding.ownerId) throw new KakaoError("ACCOUNT_MISMATCH");
      this.agent.session(binding.sessionId);
      const messages = await this.cli.messages(binding, this.controller.signal);
      if (messages.length >= 50) throw new KakaoError("MESSAGE_WINDOW_FULL");
      this.phase = "connected";
      await this.deliverResults(binding);
      for (const message of messages.sort((a, b) => BigInt(a.log_id) < BigInt(b.log_id) ? -1 : 1)) {
        if (BigInt(message.log_id) <= BigInt(binding.cursor)) continue;
        this.controller.signal.throwIfAborted();
        this.saveBinding(binding, { cursor: message.log_id });
        if (message.author_id !== binding.ownerId || message.type !== 1) continue;
        const match = /^\/heituz\s+([\s\S]+)$/.exec(message.message);
        const prompt = match?.[1]?.trim();
        if (!prompt || prompt.startsWith("[HeiTuz]")) continue;
        const result = await this.agent.dispatch(binding.sessionId, prompt);
        this.controller.signal.throwIfAborted();
        if (result.queueId) this.saveBinding(binding, { pending: [...binding.pending, result.queueId] });
        await this.send(binding, result.reply);
      }
    } catch (error) { if (!this.controller.signal.aborted) this.fail(error); }
    finally { this.busy = false; }
  }

  private saveBinding(binding: KakaoBinding, patch: Partial<KakaoBinding>) {
    const next = { ...binding, ...patch };
    this.store.save({ enabled: this.state.enabled, binding: next });
    Object.assign(binding, next);
  }

  private async deliverResults(binding: KakaoBinding) {
    for (const id of [...binding.pending]) {
      this.controller.signal.throwIfAborted();
      const text = this.agent.result(id);
      if (text === null) continue;
      const files = this.agent.files?.(id) ?? [];
      this.saveBinding(binding, { pending: binding.pending.filter(value => value !== id) });
      await this.send(binding, text);
      for (const file of files) {
        this.controller.signal.throwIfAborted();
        try { await this.cli.upload({ ...binding, file }, this.controller.signal); }
        catch { throw new KakaoError("SEND_UNCONFIRMED"); }
      }
    }
  }

  private async send(binding: KakaoBinding, reply: string) {
    this.controller.signal.throwIfAborted();
    try {
      await this.cli.send({ ...binding, text: `[HeiTuz] ${reply.slice(0, 8000)}` }, this.controller.signal);
    } catch { throw new KakaoError("SEND_UNCONFIRMED"); }
  }

  private fail(error: unknown) {
    const code = error instanceof KakaoError ? error.code : "KAKAOTALK_ERROR";
    this.error = code;
    this.phase = code === "NOT_INSTALLED" ? "not-installed" : code === "NOT_AUTHENTICATED" ? "not-authenticated" : "error";
    this.state = { ...this.state, enabled: false };
    try { this.store.save(this.state); }
    catch { this.error = "SETTINGS_WRITE_FAILED"; }
  }
}

function latest(messages: readonly KakaoMessage[]): string {
  return messages.reduce((cursor, message) => BigInt(message.log_id) > BigInt(cursor) ? message.log_id : cursor, "0");
}
