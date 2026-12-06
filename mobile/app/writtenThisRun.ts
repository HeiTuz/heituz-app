/**
 * 이번 앱 실행에서 edits/ 에 쓴 결과 파일 이름. 쓴 뒤 작업 목록에 오르기까지(클라우드 결과를 받아 dispatch하기 전 등)는
 * 목록에도 work.json에도 없을 수 있어서 남은 파일 정리가 건드리지 않게 한다. 실행이 끝나면 목록에 오르거나 사라진 파일이 된다.
 */
const written = new Set<string>();

export const noteEditWritten = (name: string) => { written.add(name); };
export const editsWrittenThisRun = (): string[] => [...written];
