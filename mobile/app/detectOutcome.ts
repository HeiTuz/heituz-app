/**
 * 얼굴 검출이 끝나는 길은 셋이다. 찾았거나, 실패했거나, 정한 시간 안에 돌아오지 않았거나.
 * 어느 쪽이든 편집기는 검출 대기(waiting)를 풀어야 한다. 풀지 못하면 색만 바꾼 편집도 저장할 수 없다.
 * 시간 자체는 호출자가 deadline Promise로 넣는다. 이 모듈은 그 결과로 상태가 어떻게 바뀌는지만 정한다.
 */
export type DetectOutcome<D> = { kind: "found"; detection: D } | { kind: "failed" } | { kind: "timeout" };
export type DetectErrorKey = "editor.noFaceMsg" | "editor.openFailed";
export type DetectSettled<D> = { detection: D | null; waiting: false; errorKey: DetectErrorKey | null };

/** 정한 시간(deadline이 이행되는 때) 전에 검출이 끝나면 그 결과, 아니면 timeout. 늦게 도착한 검출 결과는 쓰지 않는다. */
export function raceDetection<D>(detect: Promise<D>, deadline: Promise<unknown>): Promise<DetectOutcome<D>> {
  return Promise.race([
    detect.then((detection): DetectOutcome<D> => ({ kind: "found", detection }), (): DetectOutcome<D> => ({ kind: "failed" })),
    deadline.then((): DetectOutcome<D> => ({ kind: "timeout" })),
  ]);
}

/** 사진 열기가 끝난 뒤의 상태. outcome이 null이면 사진을 열지 못한 것이다. 실패와 시간 초과는 얼굴을 못 찾은 것과 같은 상태로 떨어진다. */
export function settleDetection<D>(outcome: DetectOutcome<D> | null): DetectSettled<D> {
  if (!outcome) return { detection: null, waiting: false, errorKey: "editor.openFailed" };
  if (outcome.kind === "found") return { detection: outcome.detection, waiting: false, errorKey: null };
  return { detection: null, waiting: false, errorKey: "editor.noFaceMsg" };
}
