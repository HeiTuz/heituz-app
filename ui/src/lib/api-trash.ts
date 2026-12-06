import { jsonFetch } from "./api-core";

export type TrashItem =
  | { readonly kind: "image"; readonly trashId: string; readonly filename: string; readonly deletedAt: number; readonly size: number }
  | { readonly kind: "session"; readonly trashId: string; readonly title: string; readonly nodeCount: number; readonly deletedAt: number };

const path = (id: string) => `/api/trash/${encodeURIComponent(id)}`;
export const trashFileUrl = (id: string): string => `${path(id)}/file`;
export const listTrash = (): Promise<{ items: TrashItem[] }> => jsonFetch("/api/trash");
export const restoreTrashItem = (id: string): Promise<{ ok: boolean }> => jsonFetch(`${path(id)}/restore`, { method: "POST" });
export const purgeTrashItem = (id: string): Promise<{ ok: boolean }> => jsonFetch(path(id), { method: "DELETE" });
export const emptyTrash = (): Promise<{ ok: boolean; removed: number }> => jsonFetch("/api/trash", { method: "DELETE" });
