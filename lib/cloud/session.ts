import { deviceSessionSchema, type DeviceSession } from '../../shared/cloud/auth.js';
import type { CloudSessionAnswer } from '../../shared/cloud/session.js';
import { CloudClient, CloudClientError } from './client.js';
import { loginToCloud } from './login.js';

/** 구현체는 Electron 메인 프로세스의 safeStorage이며 테스트만 메모리 저장소를 쓴다. */
export interface CloudSessionStore {
  read(): Promise<string | null>;
  write(value: string): Promise<void>;
  delete(): Promise<void>;
}
export interface CloudLogoutResult {
  readonly remoteRevoked: boolean;
}
export class CloudSession {
  private session: DeviceSession | null = null;
  private loginController: AbortController | null = null;
  private loginSettled: Promise<void> = Promise.resolve();
  private restoreFailure: string | undefined;
  private restoring: Promise<void> | null = null;
  private epoch = 0;
  readonly client: CloudClient;
  constructor(readonly baseUrl: string, private readonly store: CloudSessionStore,
    private readonly openBrowser: (url: string) => Promise<void>, private readonly now = Date.now) {
    this.client = new CloudClient(baseUrl, () => this.token());
  }
  private token(): string {
    if (!this.loggedIn()) throw new CloudClientError('CLOUD_SESSION_REQUIRED', 401);
    return this.session?.token ?? '';
  }
  loggedIn(): boolean { return this.session !== null && this.session.expiresAt > this.now(); }
  state(): CloudSessionAnswer {
    return this.session && this.loggedIn()
      ? { state: 'ready', accountId: this.session.accountId, expiresAt: this.session.expiresAt }
      : { state: 'signedOut' };
  }
  /** 마지막 복원이 실패한 사유. 로그인했거나 복원이 끝났으면 없다. */
  get restoreError(): string | undefined { return this.loggedIn() ? undefined : this.restoreFailure; }
  async restore(): Promise<void> {
    try {
      const epoch = this.epoch, stored = await this.store.read();
      // 읽는 동안 로그인이나 로그아웃이 있었으면 그쪽이 더 새것이다.
      if (epoch === this.epoch) {
        this.session = stored === null ? null : deviceSessionSchema.parse(JSON.parse(stored));
        if (this.session && !this.loggedIn()) { await this.store.delete(); this.session = null; }
      }
      this.restoreFailure = undefined;
    } catch (error) {
      this.restoreFailure = error instanceof CloudClientError ? error.code : 'CLOUD_SECURE_STORE_UNAVAILABLE';
      throw error;
    }
  }
  /** 실패한 복원만 한 번에 하나씩 다시 한다: OS 키 저장소 승인이 늦으면 시작 때의 읽기는 시간 초과로 끝난다. */
  retryRestore(): Promise<void> {
    if (!this.restoreError || this.loginController) return Promise.resolve();
    return this.restoring ??= this.restore().catch(() => {}).finally(() => { this.restoring = null; });
  }
  async login(signal: AbortSignal, consentVersion?: string): Promise<CloudSessionAnswer> {
    if (this.loginController) throw new CloudClientError('CLOUD_LOGIN_IN_PROGRESS', 409);
    const controller = new AbortController();
    this.loginController = controller;
    let finish = () => {};
    this.loginSettled = new Promise(resolve => { finish = resolve; });
    try {
      const loginSignal = AbortSignal.any([signal, controller.signal]);
      const session = await loginToCloud(this.baseUrl, this.openBrowser, loginSignal);
      controller.signal.throwIfAborted();
      if (consentVersion) {
        try {
          await new CloudClient(this.baseUrl, () => session.token)
            .request('/v1/consents', 'POST', { version: consentVersion }, loginSignal);
        } catch (error) {
          this.session = null;
          await this.store.delete();
          throw error;
        }
      }
      controller.signal.throwIfAborted();
      await this.store.write(JSON.stringify(session));
      controller.signal.throwIfAborted();
      this.epoch++;
      this.restoreFailure = undefined;
      this.session = session;
      return this.state();
    } finally { this.loginController = null; finish(); }
  }
  /** 저장된 세션의 토큰으로 동의를 보낸다. 로그아웃 없이 새 판에 다시 동의할 때 쓴다. */
  async consent(version: string, signal?: AbortSignal): Promise<CloudSessionAnswer> {
    await this.client.request('/v1/consents', 'POST', { version }, signal);
    return this.state();
  }
  async logout(): Promise<CloudLogoutResult> {
    this.loginController?.abort();
    const token = this.loggedIn() ? this.session?.token : undefined;
    this.epoch++;
    // 로그아웃 뒤에 옛 복원 실패가 되살아나 재시도가 지워지지 않은 저장소를 읽지 않게 한다.
    this.restoreFailure = undefined;
    this.session = null;
    let remoteRevoked = true;
    try {
      await this.loginSettled;
      if (token) {
        try { await new CloudClient(this.baseUrl, () => token).request('/v1/session', 'DELETE'); }
        catch { remoteRevoked = false; }
      }
    } finally {
      this.session = null;
      await this.store.delete();
    }
    return { remoteRevoked };
  }
}
