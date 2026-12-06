import type { RuntimeContext } from "../../runtimeContext.js";
import { getProviderAdapter } from "../adapters/index.js";
import { assertDirectGrokKey } from "./admission.js";
import { assertProductLane } from "../../productBoundary.js";
import { isLegacyExecutionRequest, prepareLegacyImageExecution } from "./legacy.js";
import { isOpenaiRequest, prepareOpenaiExecution } from "../adapters/openaiExecution.js";
import { isGrokRequest, prepareGrokExecution } from "../adapters/grokExecution.js";
import { isGoogleRequest, prepareGoogleExecution } from "../adapters/googleExecution.js";
import type { ExecutionProgress, ExecutionSurface, ImageExecutionRequest, PreparedImageExecution } from "./types.js";

export type * from "./types.js";

function assertAdmitted(ctx: RuntimeContext, provider: ImageExecutionRequest["provider"]): void {
  assertProductLane(ctx, provider, "image");
  assertDirectGrokKey(ctx, provider);
}

function prepareSelected(ctx: RuntimeContext, request: ImageExecutionRequest,
  progress?: ExecutionProgress): Promise<PreparedImageExecution<ExecutionSurface>> {
  if (isOpenaiRequest(request)) return prepareOpenaiExecution(ctx, request, progress);
  if (isGrokRequest(request)) return prepareGrokExecution(ctx, request, progress);
  if (isGoogleRequest(request)) return prepareGoogleExecution(ctx, request, progress);
  const adapter = getProviderAdapter(ctx, request.provider);
  if (adapter?.prepareImageExecution) return adapter.prepareImageExecution(ctx, request, progress);
  if (isLegacyExecutionRequest(request)) return prepareLegacyImageExecution(ctx, request, progress);
  throw new Error("Unreachable image execution provider");
}

export function prepareImageExecution<R extends ImageExecutionRequest>(
  ctx: RuntimeContext, request: R, progress?: ExecutionProgress,
): Promise<PreparedImageExecution<R["surface"]>>;
export async function prepareImageExecution(
  ctx: RuntimeContext, request: ImageExecutionRequest, progress?: ExecutionProgress,
): Promise<PreparedImageExecution<ExecutionSurface>> {
  assertAdmitted(ctx, request.provider);
  const prepared = await prepareSelected(ctx, request, progress);
  const { executeBatch } = prepared;
  return { execute: async () => {
    assertAdmitted(ctx, request.provider);
    return await prepared.execute();
  }, ...(executeBatch ? { executeBatch: async (count: number) => {
    assertAdmitted(ctx, request.provider);
    return await executeBatch(count);
  } } : {}) };
}
