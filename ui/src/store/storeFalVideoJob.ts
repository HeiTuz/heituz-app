import type { AppState } from "./storeTypes";

export type StoreSet = (p: Partial<AppState>) => void;
export type StoreGet = () => AppState;
