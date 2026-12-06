import { useEffect, useRef, useState } from "react";
import { withoutShape } from "./editHistory";
import { raceDetection } from "./detectOutcome";
import { packetHash } from "./editSave";
import { dropFaceValues, type ReopenNotice } from "./editStore";
import type { UseEdits, UsePhoto } from "./EditorScreen";
import type { EditorPhoto } from "./firstFlow";
import { seedAuto } from "./photoEngine";

const hashDeadlineMs = 15_000;

/**
 * 다시 연 보정본의 저장 값을 사진이 열린 뒤 한 번 되살린다. 굳힌 자동값은 먼저 캐시에 넣는다.
 * 원본을 못 열어 결과 사진으로 대신 열었으면 되살리지 않는다. 검출 패킷이 저장 때와 다르면 얼굴 번호가 어긋날 수 있어
 * 얼굴·체형 값을 가져오지 않는다. 돌려주는 notice는 에디터 위에 띄울 안내이고,
 * checking은 패킷 해시 비교가 끝나기 전이다. 그동안은 옛 패킷 기준 얼굴 값이 살아 있으니 화면이 검출 대기처럼 저장을 막는다.
 */
export function useReplay(input: EditorPhoto, opened: UsePhoto, changes: UseEdits, select: (index: number) => void) {
  const { replay } = input;
  const { photo, detection, fellBack } = opened;
  const [notice, setNotice] = useState<ReopenNotice | null>(input.notice ?? null);
  const restored = useRef(false);
  const checked = useRef(false);
  const [comparing, setComparing] = useState(false);
  useEffect(() => {
    if (!photo || restored.current) return;
    restored.current = true;
    if (fellBack) { setNotice("original"); return; }
    if (!replay) return;
    if (replay.auto && replay.edit.auto) seedAuto(photo, replay.edit.auto, replay.auto);
    select(replay.selected);
    changes.restore(replay.edit);
    if (replay.loss.length > 0) setNotice((current) => current ?? "loss");
  }, [photo, fellBack]);
  useEffect(() => {
    if (!detection || !replay || fellBack || !restored.current || checked.current) return;
    checked.current = true;
    if (replay.packetSha256 === null) return; // 저장 때 얼굴이 없었으면 비교할 것이 없다(dropFaceValues도 false)
    setComparing(true);
    // 해시는 네이티브가 계산해 JS를 막지 않는다. 계산하지 못하면 같다고 확인할 수 없으니 얼굴 값을 가져오지 않는다.
    // 해시가 끝나지 않아도 저장이 영영 막히지 않게 시한을 둔다. 시한을 넘기면 ""로 보고 얼굴 값을 버린다.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => { timer = setTimeout(resolve, hashDeadlineMs); });
    void raceDetection(packetHash(detection), deadline).then((outcome) => outcome.kind === "found" ? outcome.detection : "").then((now) => {
      clearTimeout(timer);
      setComparing(false);
      if (!dropFaceValues(replay.packetSha256, now)) return;
      select(0);
      // 되돌리기 기록에 남기지 않고, 기준에서도 같은 값을 뺀다. 아무것도 안 한 채 "바뀜"이 되지 않는다.
      changes.restore(withoutShape(changes.liveEdit.current), withoutShape(changes.baseline ?? changes.liveEdit.current));
      // 검출을 기다리는 동안 색을 바꿨다면 기록에 옛 패킷 기준 얼굴·체형 값이 들어 있다. 되돌리기로 돌아오지 않게 뺀다.
      changes.dropShape();
      setNotice((current) => current === "changed" ? current : "faces");
    });
  }, [detection, fellBack]);
  return { notice, checking: comparing };
}
