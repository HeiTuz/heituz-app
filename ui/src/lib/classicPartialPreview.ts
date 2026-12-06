import { create } from "zustand";

export const useClassicPartialPreview = create<{ frames: Record<string, string> }>(() => ({ frames: {} }));
export function setClassicPartial(requestId: string, image: string): void {
  if (!/^data:image\/(png|jpeg|webp);base64,/.test(image)) return;
  useClassicPartialPreview.setState((state) => ({ frames: { ...state.frames, [requestId]: image } }));
}
export function clearClassicPartial(requestId: string): void {
  useClassicPartialPreview.setState((state) => {
    const frames = { ...state.frames }; delete frames[requestId]; return { frames };
  });
}
