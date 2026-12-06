import { NitroModules, type HybridObject } from "react-native-nitro-modules";
import type { AlbumBridge } from "./albumLive";

// Both iOS and Android register the "HeiTuzPhotoLibrary" Nitro HybridObject.
interface PhotoLibrary extends HybridObject<{ ios: "c++"; android: "c++" }>, AlbumBridge {
  pickPhoto(): Promise<string>;
  savePhoto(path: string): Promise<boolean>;
  sharePhoto(path: string): Promise<boolean>;
  releaseInput(path: string): void;
}

let library: PhotoLibrary | undefined;
export function iosPhotoLibrary(): PhotoLibrary {
  library ??= NitroModules.createHybridObject<PhotoLibrary>("HeiTuzPhotoLibrary");
  return library;
}
