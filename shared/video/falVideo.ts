/**
 * The fal video lane's public contract, shared by server and renderer (it imports nothing, so the renderer takes it without zod).
 * fal's endpoint ids, payload field names and prices stay on the server. Only what fal's model pages state for text-to-video and
 * image-to-video is offered (read 2026-10-16, https://fal.ai/models/<endpoint>/llms.txt); reference-to-video, an "auto" length,
 * Seedance draft/bitrate/codec and Wan seed/thinking are not.
 */

export const FAL_VIDEO_GROK = "grok-imagine-video-1.5";
export const FAL_VIDEO_SEEDANCE = "seedance-2.5";
export const FAL_VIDEO_WAN = "wan-3.0";
export const FAL_VIDEO_MODELS = [FAL_VIDEO_GROK, FAL_VIDEO_SEEDANCE, FAL_VIDEO_WAN] as const;
export type FalVideoModelId = (typeof FAL_VIDEO_MODELS)[number];

export const FAL_VIDEO_MODES = ["text-to-video", "image-to-video"] as const;
export type FalVideoMode = (typeof FAL_VIDEO_MODES)[number];

export const FAL_VIDEO_RESOLUTIONS = ["480p", "720p", "1080p"] as const;
export type FalVideoResolution = (typeof FAL_VIDEO_RESOLUTIONS)[number];

export const FAL_VIDEO_DEFAULT_DURATION = 5;
export const FAL_VIDEO_DEFAULT_RESOLUTION: FalVideoResolution = "720p";
export const FAL_VIDEO_PROMPT_MAX_CHARS = 32_000;
/** The app's own request id. One id is one submission to fal, ever: a repeat is answered from its receipt. */
export const FAL_VIDEO_REQUEST_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

export interface FalVideoModelSpec {
  readonly id: FalVideoModelId;
  readonly label: string;
  readonly duration: { readonly min: number; readonly max: number };
  readonly resolutions: readonly FalVideoResolution[];
  /** null: the mode takes no aspect ratio (an image-to-video clip keeps the picture's own ratio), and one sent is refused. */
  readonly aspectRatios: Readonly<Record<FalVideoMode, readonly string[] | null>>;
  readonly defaultAspectRatio: Readonly<Record<FalVideoMode, string | null>>;
  readonly audio: "toggle" | "always";
  readonly endFrame: boolean;
  readonly promptExpansion: boolean;
}

const GROK_RATIOS = ["16:9", "4:3", "3:2", "1:1", "2:3", "3:4", "9:16"] as const;
const SEEDANCE_RATIOS = ["auto", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] as const;
const WAN_RATIOS = ["adaptive", "16:9", "4:3", "1:1", "3:4", "9:16"] as const;

export const FAL_VIDEO_SPECS: Readonly<Record<FalVideoModelId, FalVideoModelSpec>> = {
  [FAL_VIDEO_GROK]: { id: FAL_VIDEO_GROK, label: "Grok Imagine Video 1.5", duration: { min: 1, max: 15 }, resolutions: FAL_VIDEO_RESOLUTIONS,
    aspectRatios: { "text-to-video": GROK_RATIOS, "image-to-video": null }, defaultAspectRatio: { "text-to-video": "16:9", "image-to-video": null },
    audio: "always", endFrame: false, promptExpansion: false },
  [FAL_VIDEO_SEEDANCE]: { id: FAL_VIDEO_SEEDANCE, label: "Seedance 2.5", duration: { min: 4, max: 30 }, resolutions: FAL_VIDEO_RESOLUTIONS,
    aspectRatios: { "text-to-video": SEEDANCE_RATIOS, "image-to-video": null }, defaultAspectRatio: { "text-to-video": "auto", "image-to-video": null },
    audio: "toggle", endFrame: true, promptExpansion: false },
  [FAL_VIDEO_WAN]: { id: FAL_VIDEO_WAN, label: "Wan 3.0", duration: { min: 2, max: 30 }, resolutions: FAL_VIDEO_RESOLUTIONS,
    aspectRatios: { "text-to-video": WAN_RATIOS, "image-to-video": WAN_RATIOS }, defaultAspectRatio: { "text-to-video": "adaptive", "image-to-video": "adaptive" },
    audio: "toggle", endFrame: true, promptExpansion: true },
};

export function isFalVideoModel(value: unknown): value is FalVideoModelId {
  return typeof value === "string" && (FAL_VIDEO_MODELS as readonly string[]).includes(value);
}

export interface FalVideoOptions {
  readonly duration: number;
  readonly resolution: FalVideoResolution;
  readonly aspectRatio: string | null;
  readonly audio: boolean | "always";
  readonly endFrame: boolean;
  /** Wan only: false when the prompt was written by MPW, so fal does not rewrite it a second time. */
  readonly promptExpansion: boolean | null;
}

export function falVideoDefaults(model: FalVideoModelId, mode: FalVideoMode): FalVideoOptions {
  const spec = FAL_VIDEO_SPECS[model];
  return { duration: FAL_VIDEO_DEFAULT_DURATION, resolution: FAL_VIDEO_DEFAULT_RESOLUTION, aspectRatio: spec.defaultAspectRatio[mode],
    audio: spec.audio === "always" ? "always" : true, endFrame: false, promptExpansion: spec.promptExpansion ? true : null };
}

export type FalVideoImageRef = { readonly kind: "file"; readonly filename: string } | { readonly kind: "data"; readonly data: string };

export interface FalVideoRequest {
  readonly model: FalVideoModelId;
  readonly mode: FalVideoMode;
  readonly prompt: string;
  readonly options: FalVideoOptions;
  readonly start: FalVideoImageRef | null;
  readonly end: FalVideoImageRef | null;
  readonly mpw: boolean;
  readonly sessionId: string | null;
  readonly clientNodeId: string | null;
}

export type FalVideoIssueCode =
  | "FAL_VIDEO_MODEL_INVALID" | "PROMPT_REQUIRED" | "FAL_VIDEO_PROMPT_TOO_LONG" | "FAL_VIDEO_OPTION_INVALID"
  | "FAL_VIDEO_OPTION_UNSUPPORTED" | "FAL_VIDEO_IMAGE_INVALID";

export interface FalVideoIssue {
  readonly code: FalVideoIssueCode;
  readonly field: string;
  readonly message: string;
}

export type FalVideoRequestResult = { readonly ok: true; readonly request: FalVideoRequest } | { readonly ok: false; readonly issue: FalVideoIssue };

type Body = Readonly<Record<string, unknown>>;
type Checked<T> = { readonly value: T } | { readonly issue: FalVideoIssue };

/** Every field a fal video request may carry. Anything else (a Grok-only option, a key) is refused, never silently dropped. */
export const FAL_VIDEO_BODY_FIELDS = ["provider", "model", "prompt", "mode", "duration", "resolution", "aspectRatio", "audio", "sourceFilename",
  "sourceImage", "endFilename", "endImage", "mpw", "sessionId", "clientNodeId", "requestId", "expectedPlanHash", "spendCap", "async"] as const;

const issue = (code: FalVideoIssueCode, field: string, message: string): { issue: FalVideoIssue } => ({ issue: { code, field, message } });
const present = (value: unknown): boolean => value !== undefined && value !== null;

function envelopeOf(body: Body): Checked<null> {
  const extra = Object.keys(body).find((key) => present(body[key]) && !(FAL_VIDEO_BODY_FIELDS as readonly string[]).includes(key));
  if (extra) return issue("FAL_VIDEO_OPTION_UNSUPPORTED", extra, `${extra} is not an option of the fal video lane`);
  if (present(body.provider) && body.provider !== "fal") return issue("FAL_VIDEO_OPTION_INVALID", "provider", "provider must be fal");
  return { value: null };
}

function fileRef(field: string, value: unknown): Checked<FalVideoImageRef> {
  const name = typeof value === "string" ? value.replace(/^\/generated\//, "").replace(/^\/+/, "") : "";
  if (!name || name.includes("..") || name.includes("/") || name.includes("\\") || name.length > 255) {
    return issue("FAL_VIDEO_IMAGE_INVALID", field, `${field} must be the name of a generated image`);
  }
  if (/\.mp4$/i.test(name)) return issue("FAL_VIDEO_IMAGE_INVALID", field, `${field} must be an image, not a video`);
  return { value: { kind: "file", filename: name } };
}

function imageSlot(body: Body, fileField: string, dataField: string): Checked<FalVideoImageRef | null> {
  const file = body[fileField];
  const data = body[dataField];
  if (present(file) && present(data)) return issue("FAL_VIDEO_IMAGE_INVALID", dataField, `send ${fileField} or ${dataField}, not both`);
  if (present(file)) return fileRef(fileField, file);
  if (!present(data)) return { value: null };
  if (typeof data !== "string" || !data.trim()) return issue("FAL_VIDEO_IMAGE_INVALID", dataField, `${dataField} must be a data URL or base64 image`);
  return { value: { kind: "data", data: data.trim() } };
}

function durationOf(spec: FalVideoModelSpec, value: unknown): Checked<number> {
  if (!present(value)) return { value: FAL_VIDEO_DEFAULT_DURATION };
  if (typeof value !== "number" || !Number.isInteger(value) || value < spec.duration.min || value > spec.duration.max) {
    return issue("FAL_VIDEO_OPTION_INVALID", "duration", `duration must be a whole number of seconds from ${spec.duration.min} to ${spec.duration.max}`);
  }
  return { value };
}

function resolutionOf(spec: FalVideoModelSpec, value: unknown): Checked<FalVideoResolution> {
  if (!present(value)) return { value: FAL_VIDEO_DEFAULT_RESOLUTION };
  if (typeof value !== "string" || !(spec.resolutions as readonly string[]).includes(value)) {
    return issue("FAL_VIDEO_OPTION_INVALID", "resolution", `resolution must be one of: ${spec.resolutions.join(", ")}`);
  }
  return { value: value as FalVideoResolution };
}

function aspectOf(spec: FalVideoModelSpec, mode: FalVideoMode, value: unknown): Checked<string | null> {
  const allowed = spec.aspectRatios[mode];
  if (!allowed) {
    return present(value) ? issue("FAL_VIDEO_OPTION_UNSUPPORTED", "aspectRatio", `${spec.label} ${mode} keeps the picture's own aspect ratio and takes none`) : { value: null };
  }
  if (!present(value)) return { value: spec.defaultAspectRatio[mode] };
  if (typeof value !== "string" || !allowed.includes(value)) return issue("FAL_VIDEO_OPTION_INVALID", "aspectRatio", `aspectRatio must be one of: ${allowed.join(", ")}`);
  return { value };
}

function audioOf(spec: FalVideoModelSpec, value: unknown): Checked<boolean | "always"> {
  if (spec.audio === "always") {
    return present(value) && value !== true ? issue("FAL_VIDEO_OPTION_UNSUPPORTED", "audio", `${spec.label} always adds audio; it cannot be switched off`) : { value: "always" };
  }
  if (!present(value)) return { value: true };
  return typeof value === "boolean" ? { value } : issue("FAL_VIDEO_OPTION_INVALID", "audio", "audio must be true or false");
}

function optionalId(body: Body, field: string): Checked<string | null> {
  const value = body[field];
  if (!present(value)) return { value: null };
  return typeof value === "string" && value.length <= 200 ? { value } : issue("FAL_VIDEO_OPTION_INVALID", field, `${field} must be a string of at most 200 characters`);
}

function promptOf(value: unknown): Checked<string> {
  const prompt = typeof value === "string" ? value.trim() : "";
  if (!prompt) return issue("PROMPT_REQUIRED", "prompt", "Prompt is required");
  if (prompt.length > FAL_VIDEO_PROMPT_MAX_CHARS) return issue("FAL_VIDEO_PROMPT_TOO_LONG", "prompt", `prompt must be at most ${FAL_VIDEO_PROMPT_MAX_CHARS} characters`);
  return { value: prompt };
}

function modeOf(value: unknown, hasStart: boolean): Checked<FalVideoMode> {
  const derived: FalVideoMode = hasStart ? "image-to-video" : "text-to-video";
  if (present(value) && value !== derived) {
    return issue("FAL_VIDEO_OPTION_INVALID", "mode", hasStart ? "a request with a first frame is image-to-video" : "image-to-video needs a first frame (sourceFilename or sourceImage)");
  }
  return { value: derived };
}

function endOf(spec: FalVideoModelSpec, mode: FalVideoMode, end: FalVideoImageRef | null): Checked<FalVideoImageRef | null> {
  if (!end) return { value: null };
  if (!spec.endFrame) return issue("FAL_VIDEO_OPTION_UNSUPPORTED", "endImage", `${spec.label} takes no last frame`);
  if (mode !== "image-to-video") return issue("FAL_VIDEO_OPTION_UNSUPPORTED", "endImage", "a last frame needs a first frame");
  return { value: end };
}

const failed = (checked: Checked<unknown>): checked is { issue: FalVideoIssue } => "issue" in checked;
const valueOf = <T>(checked: Checked<T>): T => (checked as { value: T }).value;

/** Applies every default, or names the first rule the body breaks. An option the model or mode does not take is refused, never ignored. */
export function normalizeFalVideoRequest(body: Body): FalVideoRequestResult {
  const fail = (checked: { issue: FalVideoIssue }): FalVideoRequestResult => ({ ok: false, issue: checked.issue });
  const envelope = envelopeOf(body);
  if (failed(envelope)) return fail(envelope);
  if (!isFalVideoModel(body.model)) return fail(issue("FAL_VIDEO_MODEL_INVALID", "model", `model must be one of: ${FAL_VIDEO_MODELS.join(", ")}`));
  const spec = FAL_VIDEO_SPECS[body.model];
  const prompt = promptOf(body.prompt);
  const start = imageSlot(body, "sourceFilename", "sourceImage");
  const endSlot = imageSlot(body, "endFilename", "endImage");
  for (const checked of [prompt, start, endSlot]) if (failed(checked)) return fail(checked);
  const modeChecked = modeOf(body.mode, valueOf(start) !== null);
  if (failed(modeChecked)) return fail(modeChecked);
  const mode = valueOf(modeChecked);
  const duration = durationOf(spec, body.duration), resolution = resolutionOf(spec, body.resolution);
  const aspectRatio = aspectOf(spec, mode, body.aspectRatio), audio = audioOf(spec, body.audio);
  const end = endOf(spec, mode, valueOf(endSlot));
  const sessionId = optionalId(body, "sessionId"), clientNodeId = optionalId(body, "clientNodeId");
  for (const checked of [duration, resolution, aspectRatio, audio, end, sessionId, clientNodeId]) if (failed(checked)) return fail(checked);
  if (present(body.mpw) && typeof body.mpw !== "boolean") return fail(issue("FAL_VIDEO_OPTION_INVALID", "mpw", "mpw must be true or false"));
  const mpw = body.mpw === true;
  return { ok: true, request: { model: body.model, mode, prompt: valueOf(prompt),
    options: { duration: valueOf(duration), resolution: valueOf(resolution), aspectRatio: valueOf(aspectRatio), audio: valueOf(audio),
      endFrame: valueOf(end) !== null, promptExpansion: spec.promptExpansion ? !mpw : null },
    start: valueOf(start), end: valueOf(end), mpw, sessionId: valueOf(sessionId), clientNodeId: valueOf(clientNodeId) } };
}

export interface FalVideoEstimate {
  readonly unit: "credits" | null;
  readonly amount: number | null;
  readonly source: string;
  /** `provisional`: fal's own per-second figure. The bill can be higher, so it is shown as an estimate and is never a limit. */
  readonly basis?: "exact" | "upper-bound" | "provisional" | undefined;
  readonly billedSeconds: number;
}

export type FalVideoAvailability = { readonly ok: true } | { readonly ok: false; readonly code: string };

export interface FalVideoQuote {
  readonly schema: "imggen2.fal-video-quote/1";
  readonly provider: "fal";
  readonly model: FalVideoModelId;
  readonly mode: FalVideoMode;
  readonly options: FalVideoOptions;
  readonly estimate: FalVideoEstimate;
  /** What the user confirms; the submission carries it back as `expectedPlanHash`. */
  readonly planHash: string;
  readonly spendCapCheckable: boolean;
  /** false on a server that cannot submit (the product build until paid video generation opens). */
  readonly available: FalVideoAvailability;
}

/**
 * `submitting` the one POST is being made; `running` this server is waiting for fal; `accepted` fal has the request and nobody waits
 * (a look-up can fetch it); `succeeded` the file is saved; `failed` fal said there is no result; `unknown` nothing can tell.
 */
export type FalVideoJobState = "submitting" | "running" | "accepted" | "succeeded" | "failed" | "unknown";

export interface FalVideoJobView {
  readonly schema: "imggen2.fal-video-job/1";
  readonly requestId: string;
  readonly provider: "fal";
  readonly model: FalVideoModelId;
  readonly mode: FalVideoMode;
  readonly options: FalVideoOptions;
  readonly state: FalVideoJobState;
  /** The user stopped waiting; a request fal was already running may still have finished. */
  readonly canceled: boolean;
  readonly phase: string | null;
  readonly code: string | null;
  readonly charge: "none" | "possible" | "unknown" | null;
  /** A GET-only look-up can still say more. */
  readonly lookup: boolean;
  readonly estimate: FalVideoEstimate;
  readonly planHash: string;
  readonly result: { readonly filename: string; readonly url: string } | null;
  readonly submittedAt: number;
  readonly sessionId: string | null;
  readonly clientNodeId: string | null;
}
