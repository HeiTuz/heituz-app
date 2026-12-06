import { config } from '../../config.js';
import { CloudSession } from './session.js';
import { desktopCloudBridge } from './desktopBridge.js';
import { cloudCreditPlanSource, type CreditPlanSource } from './creditPlan.js';
import { CloudClientError, type CloudClient } from './client.js';
import { cloudPort } from '../fal/cloudPort.js';
import { falReservationCredits } from '../credits/falPriceCatalog.js';
import { loadDevelopmentPolicy } from '../credits/developmentPolicy.js';
import type { FalQueuePort } from '../fal/types.js';

interface CloudRuntime {
  cloudSession?: CloudSession;
  cloudClient?: CloudClient;
  cloudPort?: FalQueuePort;
  creditPlanSource?: CreditPlanSource | undefined;
}

/** 환경 설정이 없는 기존 제품 경로는 저장소 접근조차 하지 않는다. */
export async function configureCloudRuntime(ctx: CloudRuntime, baseUrl = config.cloud.url): Promise<void> {
  if (!baseUrl) return;
  const bridge = desktopCloudBridge(baseUrl);
  const session = ctx.cloudSession ?? new CloudSession(baseUrl, bridge.store, bridge.openBrowser);
  // OS 저장소가 잠겼거나 desktop IPC가 없는 실행에서도 계정 연결 레인은 그대로 쓴다.
  if (!ctx.cloudSession) await session.restore().catch(() => {});
  ctx.cloudSession = session;
  ctx.cloudClient = session.client;
  // 정책은 제출 때마다 읽는다: 설정 파일이 바뀌거나 깨져도 앱의 계획과 같은 기준으로 반응한다.
  ctx.cloudPort = cloudPort(session.client, undefined, input => falReservationCredits(loadDevelopmentPolicy(config.storage.configDir), {
    model: input.modelId, size: input.size, quality: input.quality, inputImages: input.images.length, promptChars: input.prompt.length }));
  const source = cloudCreditPlanSource(session.client);
  ctx.creditPlanSource ??= { ...source, read: async () => {
    // 이번 답은 기다리지 않는다: 저장소가 계속 막혀 있으면 읽기 하나가 bridge 제한 시간만큼 걸린다.
    void session.retryRestore();
    if (session.restoreError) throw new CloudClientError(session.restoreError, 503);
    return source.read();
  } };
}
