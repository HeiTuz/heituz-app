import { Directory, Paths } from "expo-file-system";

// editSave.packetHash가 캐시에 잠깐 쓰는 임시 파일의 이름 모양. 쓰는 도중 앱이 죽으면 남는다.
export const isPacketTemp = (name: string) => /^packet-.*\.bin$/.test(name);

/** 남은 packet-*.bin을 지운다. 앱 시작 때와 계정 삭제 때 부른다. 캐시라 못 지워도 넘어간다. */
export function removePacketTemps() {
  try {
    for (const entry of new Directory(Paths.cache).list()) {
      try { if (isPacketTemp(entry.name)) entry.delete(); } catch { /* 이미 없다 */ }
    }
  } catch { /* 캐시 폴더를 못 읽으면 OS가 치운다 */ }
}
