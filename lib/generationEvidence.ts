type Phase = "planner" | "render" | "chat" | "video" | "download";
interface Evidence {
  echo: Record<string, unknown>;
  upstreamReached?: boolean;
  upstreamHttpStatus?: number;
  upstreamResponsePhase?: Phase;
  upstreamPhase?: Phase;
  failurePhase?: Phase;
  renderParts?: number;
  plannerPrompts?: number;
  partialImageIndexes?: number[];
}
const pending = new Map<string, Evidence>();
const stageOf = (phase: Phase): Phase => phase === "chat" ? "planner" : phase === "video" ? "render" : phase;
const usageKeys = new Set(["input_tokens", "output_tokens", "total_tokens", "input_tokens_details", "output_tokens_details", "cached_tokens", "reasoning_tokens", "image_tokens", "text_tokens", "cost_in_usd_ticks", "grok_cost_usd_ticks"]);

function entry(requestId: string | null | undefined): Evidence | null {
  if (!requestId) return null;
  const existing = pending.get(requestId);
  if (existing) return existing;
  if (pending.size >= 128) pending.delete(pending.keys().next().value!);
  const value: Evidence = { echo: {} }; pending.set(requestId, value); return value;
}
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function usageOf(value: unknown, depth = 0): Record<string, unknown> {
  if (depth > 3) return {};
  return Object.fromEntries(Object.entries(record(value)).flatMap(([key, item]): Array<[string, unknown]> => {
    if (!usageKeys.has(key)) return [];
    if (typeof item === "number" && Number.isFinite(item)) return [[key, item]];
    return item && typeof item === "object" ? [[key, usageOf(item, depth + 1)]] : [];
  }));
}
export function noteGenerationRequest(requestId: string | null | undefined, phase: Phase, renderParts?: number): void {
  const item = entry(requestId); if (!item) return;
  item.upstreamPhase = stageOf(phase); delete item.failurePhase;
  if (renderParts !== undefined) item.renderParts = renderParts;
}
export function noteGenerationResponse(requestId: string | null | undefined, phase: Phase, raw: unknown, status?: number): void {
  const item = entry(requestId); if (!item) return;
  const data = record(raw), echo: Record<string, unknown> = {};
  for (const key of ["model", "size", "quality", "background", "output_format"]) {
    const value = data[key];
    if (typeof value === "string" && /^[\w.:/-]{1,128}$/.test(value)) echo[key] = value;
  }
  if (data.usage && typeof data.usage === "object") echo.usage = usageOf(data.usage);
  if (typeof data.respect_moderation === "boolean") echo.respect_moderation = data.respect_moderation;
  if (Array.isArray(data.data)) echo.responseItems = data.data.slice(0, 32).map((value) => {
    const part = record(value);
    return { base64: typeof part.b64_json === "string", url: typeof part.url === "string", ...(typeof part.respect_moderation === "boolean" ? { respect_moderation: part.respect_moderation } : {}) };
  });
  const effort = record(data.reasoning).effort;
  if (typeof effort === "string" && /^[a-z]{1,16}$/.test(effort)) echo.reasoning = { effort };
  if (Array.isArray(data.output)) echo.web_search_call = data.output.filter((part) => record(part).type === "web_search_call").length;
  item.echo[phase] = { ...record(item.echo[phase]), ...echo };
  if (status !== undefined) { item.upstreamReached = true; item.upstreamHttpStatus = status; item.upstreamResponsePhase = phase; if (status >= 400) item.failurePhase = stageOf(phase); }
}
export function noteGenerationFailure(requestId: string | null | undefined, phase: Phase): void {
  const item = entry(requestId); if (item) item.failurePhase = stageOf(phase);
}
export function noteGenerationPartial(requestId: string | null | undefined, index: number | null | undefined): void {
  const item = entry(requestId); if (!item || typeof index !== "number" || !Number.isInteger(index)) return;
  item.partialImageIndexes = [...(item.partialImageIndexes ?? []), index].slice(-128);
}
export function notePlannerPrompts(requestId: string | null | undefined, count: number, add = false): void {
  const item = entry(requestId); if (item) item.plannerPrompts = count + (add ? item.plannerPrompts ?? 0 : 0);
}
export function takeGenerationEvidence(requestId: string): Record<string, unknown> {
  const item = pending.get(requestId); pending.delete(requestId);
  return item ? { ...item } : {};
}
export function peekGenerationEvidence(requestId: string): Record<string, unknown> {
  const item = pending.get(requestId);
  return item ? { ...item, echo: { ...item.echo } } : {};
}
