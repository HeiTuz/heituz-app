/**
 * 첫 데모 흐름의 상태. 화면 틀(shell.tsx)과 화면(PreviewApp.tsx)은 이 상태만 읽는다.
 * 설계 3.4절 이동 규칙: 탭마다 자기 push 스택, 탭 재선택은 루트로, S4는 모달,
 * 저장하면 보정본 S3로, 저장 없이 나가면 연 화면으로 돌아간다.
 */

import type { EditValues } from './editModel';
import { translate, type AppLocale } from './i18nCore';
import type { RecipeLoss } from './editRecipe';
import type { EditLink, ReopenNotice, SourceRef } from './editStore';
import type { AutoColorResult } from '../modules/render/color/autoColor';

export type TabId = 'style' | 'edit' | 'library';

export const TABS: ReadonlyArray<{ id: TabId; label: string }> = [
  { id: 'style', label: '스타일' },
  { id: 'edit', label: '편집' },
  { id: 'library', label: '라이브러리' },
];

/** 다시 연 보정본이 에디터에 되살릴 값. 저장하지 않는다(레시피 사이드카가 정본이다). */
export type Replay = {
  edit: EditValues; selected: number; auto: AutoColorResult | null; loss: readonly RecipeLoss[]; packetSha256: string | null;
};

/**
 * assetId·source·replay·fallbackPath·notice는 메모리에만 둔다. 앨범에서 연 사진의 id, 다시 연 보정본의 원본 참조와 되살릴 값,
 * 원본을 열지 못할 때 대신 열 결과 사진, 에디터에 띄울 안내다.
 */
export type EditorPhoto = {
  id: string; path: string; generated?: boolean; watermarked?: boolean; assetId?: string; source?: SourceRef;
  replay?: Replay; fallbackPath?: string; notice?: ReopenNotice;
};

/** 내 작업에 들어가는 보정본. 원본 사진은 건드리지 않는다. */
export type CloudReceipt = {
  jobId: string; quoteId: string; quotedCredits: number; chargedCredits: number; balanceBefore: number; balanceAfter: number;
};
/** videoPath는 퀵 애니메이트 MP4이다. path는 항상 PNG라서 격자와 보정 흐름은 그대로 쓴다. */
export type WorkItem = EditorPhoto & {
  sourceId: string; trial?: boolean; faceCard?: "open" | "closed"; receipt?: CloudReceipt; edit?: EditLink;
  videoPath?: string; videoReceipt?: CloudReceipt;
};

/** S3 결과 보기. */
export type ResultRoute = { kind: 'result'; itemId: string };

/** S4 보정 모달. openedFrom은 저장 뒤 S3를 쌓을 탭이다. */
export type EditorSession = { photo: EditorPhoto; openedFrom: TabId };

export type FlowState = {
  tab: TabId;
  stacks: Record<TabId, ResultRoute[]>;
  items: WorkItem[];
  newResult: string | null;
  sessionFaceCardId: string | null;
  editor: EditorSession | null;
  /** S1 맨 위에 보이는, 스타일을 입힐 사진. */
  stylePhotoPath: string | null;
};

export const initialFlowState: FlowState = {
  tab: 'style',
  stacks: { style: [], edit: [], library: [] },
  items: [],
  newResult: null,
  sessionFaceCardId: null,
  editor: null,
  stylePhotoPath: null,
};

export type FlowAction =
  | { type: 'selectTab'; tab: TabId }
  | { type: 'pop' }
  | { type: 'openEditor'; photo: EditorPhoto }
  | { type: 'cancelEditor' }
  | { type: 'saveEditor'; path: string; generated?: boolean; edit?: EditLink }
  | { type: 'saveTrial'; path: string; watermarked?: boolean; offerFaceCard?: boolean }
  | { type: 'saveCloudResult'; path: string; receipt: CloudReceipt; openNow?: boolean }
  | { type: 'saveQuickAnimate'; itemId: string; videoPath: string; receipt: CloudReceipt }
  | { type: 'closeFaceCard'; itemId: string }
  | { type: 'viewNewResult' }
  | { type: 'dismissResultNotice' }
  | { type: 'openResult'; itemId: string }
  | { type: 'useForStyle'; itemId: string }
  | { type: 'stylePhoto'; path: string }
  | { type: 'clearStylePhoto' }
  | { type: 'openStyleHome' }
  | { type: 'deleteItem'; itemId: string }
  | { type: 'resumeTab'; tab: TabId; stack: ResultRoute[] };

export function flowReducer(state: FlowState, action: FlowAction): FlowState {
  switch (action.type) {
    case 'resumeTab': return { ...state, tab: action.tab, stacks: { ...state.stacks, [action.tab]: action.stack } };
    case 'openStyleHome': return { ...state, tab: 'style', stacks: { ...state.stacks, style: [] } };
    case 'selectTab':
      return action.tab !== state.tab
        ? { ...state, tab: action.tab }
        : { ...state, stacks: { ...state.stacks, [action.tab]: [] } };
    case 'pop':
      return { ...state, stacks: { ...state.stacks, [state.tab]: state.stacks[state.tab].slice(0, -1) } };
    case 'openEditor':
      return state.editor ? state : { ...state, editor: { photo: action.photo, openedFrom: state.tab } };
    case 'cancelEditor': return { ...state, editor: null };
    case 'saveEditor': {
      if (!state.editor) return state;
      const { photo, openedFrom } = state.editor;
      const parent = findItem(state.items, photo.id);
      return saveWork(state, action.path, parent?.trial ? parent.id : parent?.sourceId ?? photo.id, openedFrom, false, parent?.watermarked, action.generated ?? photo.generated, action.edit);
    }
    case 'saveTrial':
      return withFaceCard(saveWork(state, action.path, action.path, state.tab, true, action.watermarked, true), action.offerFaceCard);
    case 'saveCloudResult': return saveCloudResult(state, action.path, action.receipt, action.openNow);
    case 'saveQuickAnimate': return saveQuickAnimate(state, action.itemId, action.videoPath, action.receipt);
    case 'closeFaceCard': return closeOneFaceCard(state, action.itemId);
    case 'viewNewResult': return state.newResult ? openResult(state, 'library', state.newResult) : state;
    case 'dismissResultNotice': return { ...state, newResult: null };
    case 'openResult': return openResult(state, state.tab, action.itemId);
    case 'useForStyle': {
      const item = findItem(state.items, action.itemId);
      return item ? flowReducer(state, { type: 'stylePhoto', path: item.path }) : state;
    }
    case 'stylePhoto':
      return { ...state, tab: 'style', stacks: { ...state.stacks, style: [] }, stylePhotoPath: action.path };
    case 'clearStylePhoto': return { ...state, stylePhotoPath: null };
    case 'deleteItem': return deleteWorkItem(state, action.itemId);
  }
}

function deleteWorkItem(state: FlowState, itemId: string): FlowState {
  const removed = findItem(state.items, itemId);
  const drop = (routes: ResultRoute[]) => routes.filter((route) => route.kind !== 'result' || route.itemId !== itemId);
  return {
    ...state,
    items: state.items.filter((item) => item.id !== itemId),
    stacks: { style: drop(state.stacks.style), edit: drop(state.stacks.edit), library: drop(state.stacks.library) },
    newResult: state.newResult === itemId ? null : state.newResult,
    sessionFaceCardId: state.sessionFaceCardId === itemId ? null : state.sessionFaceCardId,
    stylePhotoPath: removed && state.stylePhotoPath === removed.path ? null : state.stylePhotoPath,
  };
}

function saveCloudResult(state: FlowState, path: string, receipt: CloudReceipt, openNow?: boolean): FlowState {
  const id = `cloud-${receipt.jobId}`;
  if (findItem(state.items, id)) return state;
  const item: WorkItem = { id, sourceId: id, path, trial: true, generated: true, receipt };
  const items = [item, ...state.items];
  if (openNow) {
    const route: ResultRoute = { kind: 'result', itemId: id };
    return { ...state, items, newResult: null, stacks: { ...state.stacks, style: [...state.stacks.style, route] } };
  }
  return { ...state, items, newResult: id };
}

/** 이미 영상이 있는 작업에는 덮어쓰지 않는다. */
function saveQuickAnimate(state: FlowState, itemId: string, videoPath: string, receipt: CloudReceipt): FlowState {
  const item = findItem(state.items, itemId);
  if (!item || item.videoPath) return state;
  return { ...state, items: state.items.map((next) => next.id === itemId ? { ...next, videoPath, videoReceipt: receipt } : next) };
}

function saveWork(state: FlowState, path: string, sourceId: string, target: TabId, trial: boolean,
  watermarked?: boolean, generated?: boolean, edit?: EditLink): FlowState {
  let id = path;
  if (trial) {
    let sequence = state.items.length + 1;
    do { id = `trial-${sequence++}`; } while (state.items.some((item) => item.id === id || item.sourceId === id));
  }
  const item: WorkItem = { id, path, sourceId, trial, generated, watermarked, ...(edit ? { edit } : {}) };
  if (trial) return { ...state, items: [item, ...state.items], newResult: id };
  const result: ResultRoute = { kind: 'result', itemId: item.id };
  return {
    ...state, items: [item, ...state.items],
    stacks: { ...state.stacks, [target]: [...state.stacks[target], result] },
    editor: null,
  };
}

function withFaceCard(state: FlowState, offer: boolean | undefined): FlowState {
  if (!offer || !state.newResult || state.sessionFaceCardId) return state;
  return {
    ...state,
    sessionFaceCardId: state.newResult,
    items: state.items.map((item) => item.id === state.newResult ? { ...item, faceCard: "open" } : item),
  };
}

export function showFaceCard(sessionId: string | null, item: { id: string; faceCard?: string } | undefined) {
  return !!item && sessionId === item.id && item.faceCard !== "closed";
}

function closeOneFaceCard(state: FlowState, itemId: string): FlowState {
  return { ...state, items: state.items.map((item) => item.id === itemId ? { ...item, faceCard: "closed" } : item) };
}

function openResult(state: FlowState, tab: TabId, itemId: string): FlowState {
  const route: ResultRoute = { kind: 'result', itemId };
  return { ...state, tab, newResult: state.newResult === itemId ? null : state.newResult,
    stacks: { ...state.stacks, [tab]: [...state.stacks[tab], route] } };
}

export function findItem(items: WorkItem[], itemId: string): WorkItem | undefined {
  return items.find((item) => item.id === itemId);
}

/** pickPhoto()가 주는 경로를 Image가 읽는 uri로 바꾼다. */
export function toImageUri(path: string): string {
  return path.includes('://') ? path : `file://${path}`;
}

export function photoFromPath(path: string, assetId?: string): EditorPhoto {
  return { id: `photo:${path}`, path, ...(assetId ? { assetId } : {}) };
}

/** 최신 작업 묶음부터, 생성 결과 바로 뒤에 해당 보정본을 최신순으로 둔다. */
export function libraryGridItems(items: readonly WorkItem[], locale: AppLocale = 'ko') {
  const roots = new Map(items.filter((item) => item.trial).map((item) => [item.id, item]));
  const groups = new Map<string, WorkItem[]>();
  for (const item of items) {
    const root = item.trial ? item : roots.get(item.sourceId);
    const key = root?.id ?? item.id;
    const group = groups.get(key) ?? [];
    if (!groups.has(key)) groups.set(key, group);
    if (root === item) group.unshift(item);
    else group.push(item);
  }
  return [...groups.values()].flat().map((item, index) => ({
    id: item.id, path: item.path, label: translate(locale, item.trial ? 'library.generatedItem' : 'library.editedItem', { n: index + 1 }),
  }));
}
