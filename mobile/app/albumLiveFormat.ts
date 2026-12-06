import { albumCopy, type AlbumPhase, type AlbumPhoto } from "./albumState";

export const albumFixtureKey = "EXPO_PUBLIC_HEITUZ_ALBUM_FIXTURE";

export type NativeAccess = "full" | "limited" | "denied" | "undetermined";

export type AlbumBridge = {
  getAccess(): Promise<string>;
  requestAccess(): Promise<string>;
  listPhotos(): Promise<string>;
  thumbnail(id: string): Promise<string>;
  openAsset(id: string): Promise<string>;
  manageLimited(): Promise<void>;
  getRevision(): number;
};

export type LivePhoto = { id: string; createdAt: number };

export function albumUsesFixture(os: string): boolean {
  return process.env.EXPO_PUBLIC_HEITUZ_ALBUM_FIXTURE === "1" || (os !== "ios" && os !== "android");
}

export function parseNativeAccess(value: string): NativeAccess | null {
  if (value === "full" || value === "limited" || value === "denied" || value === "undetermined") return value;
  return null;
}

function photoRecord(value: unknown): value is LivePhoto {
  if (value === null || typeof value !== "object") return false;
  const id = (value as { id?: unknown }).id;
  const createdAt = (value as { createdAt?: unknown }).createdAt;
  return typeof id === "string" && id.length > 0 && typeof createdAt === "number" && Number.isFinite(createdAt);
}

export function parsePhotoIndex(text: string): { ok: true; photos: LivePhoto[] } | { ok: false } {
  try {
    const value: unknown = JSON.parse(text);
    if (!Array.isArray(value)) return { ok: false };
    const photos: LivePhoto[] = [];
    for (const item of value) {
      if (!photoRecord(item)) return { ok: false };
      photos.push({ id: item.id, createdAt: item.createdAt });
    }
    return { ok: true, photos };
  } catch {
    return { ok: false };
  }
}

type ListedPhoto = { id: string; createdAt: number };
type PhaseView = {
  access: "disconnected" | "full" | "limited" | "denied";
  photos: readonly unknown[];
  loading: boolean;
  error: string | null;
  queryFailed: boolean;
  booting: boolean;
};

const photoDateFormat = new Intl.DateTimeFormat("ko-KR", {
  month: "long",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

export function photoLabel(createdAt: number, index: number): string {
  if (createdAt < 1_000_000_000_000) return "사진 " + (index + 1);
  return photoDateFormat.format(createdAt);
}

export const openFailedCopy = "사진을 불러오지 못했어요.";

export function openFailureMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (message.startsWith("사진") && !message.includes("HeiTuzPhotoLibrary")) return message;
  return openFailedCopy;
}

export function limitedFailureMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if ((message.startsWith("선택한") || message.startsWith("사진")) && !message.includes("HeiTuzPhotoLibrary")) {
    return message;
  }
  return albumCopy.failed;
}

export type OpenOutcome = { ok: true; path: string } | { ok: false; message: string } | null;

class LazyAlbumPhoto implements AlbumPhoto {
  readonly id: string;
  readonly path = "";
  readonly createdAt: number;
  private readonly index: number;
  private cachedLabel: string | undefined;

  constructor(id: string, createdAt: number, index: number) {
    this.id = id;
    this.createdAt = createdAt;
    this.index = index;
  }

  get label(): string {
    if (this.cachedLabel === undefined) {
      this.cachedLabel = photoLabel(this.createdAt, this.index);
    }
    return this.cachedLabel;
  }
}

function compareListed(left: ListedPhoto, right: ListedPhoto): number {
  return right.createdAt - left.createdAt || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}

function isNewestFirst(photos: readonly ListedPhoto[]): boolean {
  for (let index = 1; index < photos.length; index += 1) {
    const prev = photos[index - 1];
    const curr = photos[index];
    if (prev.createdAt < curr.createdAt) return false;
    if (prev.createdAt === curr.createdAt && prev.id > curr.id) return false;
  }
  return true;
}

export function composeLivePhotos(photos: readonly ListedPhoto[]): AlbumPhoto[] {
  const ordered = isNewestFirst(photos) ? photos : [...photos].sort(compareListed);
  const result = new Array<AlbumPhoto>(ordered.length);
  for (let index = 0; index < ordered.length; index += 1) {
    const photo = ordered[index];
    result[index] = new LazyAlbumPhoto(photo.id, photo.createdAt, index);
  }
  return result;
}

export function livePhase(view: PhaseView): AlbumPhase {
  if (view.booting) return "loading";
  if (view.queryFailed || view.error) return "failed";
  if (view.access === "disconnected" || view.access === "denied") return view.access;
  if (view.loading && view.photos.length === 0) return "loading";
  if (view.photos.length === 0) return "empty";
  return view.access;
}

export function sameIdList(current: ReadonlySet<string>, ids: readonly string[]): boolean {
  if (current.size !== ids.length) return false;
  for (const id of ids) if (!current.has(id)) return false;
  return true;
}

export function takeOpenResult(
  result: OpenOutcome,
  alive: boolean,
  id: string,
  onView: (path: string, id: string) => void,
  release: (path: string) => void,
) {
  if (result == null || !result.ok) return;
  if (!alive) {
    release(result.path);
    return;
  }
  onView(result.path, id);
}

export const limitedAccessHint = "일부 사진만 보이고 있어요. 설정에서 접근을 넓히면 더 많은 사진을 볼 수 있어요";

const noPhotos: never[] = [];

/** 셀 크기와 헤더 높이가 정해지기 전에는 행을 높이 0으로 캐시하지 않도록 빈 목록을 쓴다. */
export function gridListData<T>(cell: number, headerHeight: number | null, photos: T[]): T[] {
  return cell > 0 && headerHeight !== null ? photos : noPhotos;
}
