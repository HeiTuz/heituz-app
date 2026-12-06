import { create } from "zustand";
import type { GenerateItem } from "../types";
// Spelled `../store/useAppStore` like every other import of it: the render tests swap the store by that path.
import { useAppStore } from "../store/useAppStore";

export type WorkTargetSource = "library" | "agent" | "styles";

export interface WorkTargetOffer {
  readonly item: GenerateItem;
  readonly from: WorkTargetSource;
}

export interface WorkTargetState {
  /** A result another screen offers as the thing to work on. Nothing takes it until `accept`. */
  offer: WorkTargetOffer | null;
  offerTarget: (item: GenerateItem, from: WorkTargetSource) => void;
  /** Makes the offered result the current one and clears the offer. It does not move the screen. */
  accept: () => void;
  dismiss: () => void;
}

/** The other stores are read inside functions only (see `storeEditSession`). */
export const useWorkTarget = create<WorkTargetState>((set, get) => ({
  offer: null,
  offerTarget: (item, from) => set({ offer: { item, from } }),
  accept: () => {
    const offer = get().offer;
    if (!offer) return;
    useAppStore.getState().selectHistory(offer.item);
    set({ offer: null });
  },
  dismiss: () => {
    if (get().offer) set({ offer: null });
  },
}));
