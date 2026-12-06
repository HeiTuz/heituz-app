import type { AppState, StoreGet, StoreSet } from "./storeTypes";
import { loadAssetsImpl, loadMoreAssetsImpl, setAssetsFiltersImpl, saveToAssetsImpl, updateAssetItemImpl, deleteAssetItemImpl, createAssetFolderImpl, renameAssetFolderImpl, moveAssetFolderImpl, deleteAssetFolderImpl, refreshFoldersImpl } from "./storeAssetsImpl";
import { generateAssetGenImpl, retryAssetGenSaveImpl } from "./storeAssetGenImpl";

export const createAssetSlice = (set: StoreSet, get: StoreGet, initialProvider: AppState["provider"]) => ({
  assets: [],
  assetsFolders: [],
  assetsTags: [],
  assetsLoading: false,
  assetsLoadError: false,
  assetsCursor: null,
  assetsFilters: { kind: null, folderId: null, tag: null, q: "" },
  assetGenPrompt: "",
  assetGenBackground: "chroma-green",
  assetGenProvider: initialProvider === "grok" || initialProvider === "grok-api" ? initialProvider : "oauth",
  assetGenKind: "image",
  assetGenVideoDuration: 5,
  assetGenVideoResolution: "720p",
  assetGenVideoAspect: "1:1",
  setAssetGenVideoDuration: (v) => set({ assetGenVideoDuration: v }),
  setAssetGenVideoResolution: (v) => set({ assetGenVideoResolution: v }),
  setAssetGenVideoAspect: (v) => set({ assetGenVideoAspect: v }),
  assetGenItems: [],
  assetGenSaveFailures: [],
  assetGenLastError: null,
  assetGenLastErrorUnconfirmed: false,
  setAssetGenLastError: (v) => set({ assetGenLastError: v }),
  keyingTarget: null,
  setKeyingTarget: (item) => set({ keyingTarget: item }),
  vectorizeTarget: null,
  setVectorizeTarget: (item) => set({ vectorizeTarget: item }),
  addAssetGenDerivedItem: (item) => set((state) => (
    item.filename && state.assetGenItems.some((entry) => entry.filename === item.filename)
      ? {}
      : { assetGenItems: [item, ...state.assetGenItems] }
  )),
  selectedProjectId: null,
  setSelectedProject: (id) => {
    set({ selectedProjectId: id });
    // Keep the assets tab in sync: project selection maps to the folder filter.
    setAssetsFiltersImpl({ folderId: id }, set, get);
  },
  loadAssetFolders: () => refreshFoldersImpl(set),
  retryAssetGenSave: (requestId) => retryAssetGenSaveImpl(requestId, set, get),
  setAssetGenPrompt: (v) => set({ assetGenPrompt: v }),
  setAssetGenBackground: (v) => set({ assetGenBackground: v }),
  setAssetGenProvider: (v) => set((state) => ({
    assetGenProvider: v,
    assetGenKind: v === "grok" || v === "grok-api" ? state.assetGenKind : "image",
    // Grok has no transparent-background parameter, so switching to it must
    // not leave a stale "transparent" selection that silently returns an
    // opaque image.
    ...((v === "grok" || v === "grok-api") && state.assetGenBackground === "transparent"
      ? { assetGenBackground: "chroma-green" as const }
      : {}),
  })),
  setAssetGenKind: (v) => set({ assetGenKind: v }),
  generateAssetGen: () => generateAssetGenImpl(set, get),
  loadAssets: (reset) => loadAssetsImpl(reset, set, get),
  loadMoreAssets: () => loadMoreAssetsImpl(set, get),
  setAssetsFilters: (patch) => setAssetsFiltersImpl(patch, set, get),
  saveToAssets: (item) => saveToAssetsImpl(item, set, get),
  updateAssetItem: (id, patch) => updateAssetItemImpl(id, patch, set),
  deleteAssetItem: (id) => deleteAssetItemImpl(id, set),
  createAssetFolder: (name, parentId) => createAssetFolderImpl(name, parentId, set),
  renameAssetFolder: (id, name) => renameAssetFolderImpl(id, name, set),
  moveAssetFolder: (id, parentId) => moveAssetFolderImpl(id, parentId, set),
  deleteAssetFolder: (id) => deleteAssetFolderImpl(id, set),
}) satisfies Partial<AppState>;
