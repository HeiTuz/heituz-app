import { Directory, File, Paths } from "expo-file-system";
import type { FaceState } from "./faceModel";
import { createFaceStorage, type FaceEnrollment, type FaceStorageFiles } from "./faceStorageCore";
import { toImageUri } from "./firstFlow";

function storage(folder = "face-enrollment") {
  const directory = new Directory(Paths.document, folder);
  const file = (name: string) => new File(directory, name);
  const prepare = () => directory.create({ idempotent: true, intermediates: true });
  const files: FaceStorageFiles = {
    list: () => directory.exists
      ? directory.list().filter((entry) => entry instanceof File).map((entry) => entry.name)
      : [],
    uri: (name) => file(name).uri,
    hasImage: (name) => {
      const image = file(name);
      return image.exists && (image.size ?? 0) > 0;
    },
    copy: (source, name) => {
      prepare();
      new File(toImageUri(source)).copySync(file(name));
    },
    read: (name) => file(name).textSync(),
    write: (name, text) => {
      prepare();
      file(name).writeSync(text);
    },
    rename: (source, target) => file(source).rename(target),
    remove: (name) => file(name).delete(),
  };
  return createFaceStorage(files);
}

export function loadFaceEnrollment(folder?: string): FaceEnrollment {
  return storage(folder).load();
}

export function saveFaceEnrollment(state: FaceState, bodySheet: string | null, folder?: string): FaceEnrollment {
  return storage(folder).save(state, bodySheet);
}
