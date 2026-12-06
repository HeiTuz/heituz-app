import { existsSync } from "node:fs";
import { join } from "node:path";

/**
 * The build outputs some tests run or read. They are written next to the sources (`tsc` with `outDir: "."`) or into `ui/dist`, and are not
 * in git, so a fresh checkout or worktree has none of them and those tests fail with an error that never says why.
 */
export const BUILD_ARTIFACTS = [
  { file: "server.js", command: "npm run build:server" },
  { file: join("bin", "imggen2.js"), command: "npm run build:cli" },
  { file: join("ui", "dist", "index.html"), command: "npm run ui:build" },
];

/** The artifacts that are missing under `root`, each with the command that makes it. */
export function missingBuildArtifacts(root, exists = existsSync) {
  return BUILD_ARTIFACTS.filter((artifact) => !exists(join(root, artifact.file)));
}

/** The message that names what is missing and the commands to run, or null when everything is built. */
export function buildArtifactsMessage(root, exists = existsSync) {
  const missing = missingBuildArtifacts(root, exists);
  if (missing.length === 0) return null;
  const commands = [...new Set(missing.map((artifact) => artifact.command))].map((command) => `  scripts/isolated.sh ${command}`);
  return [
    "테스트를 시작하지 않았습니다. 빌드 산출물이 없습니다(새 체크아웃이나 워크트리에서는 먼저 빌드해야 합니다).",
    `없는 파일: ${missing.map((artifact) => artifact.file).join(", ")}`,
    "다음을 실행한 뒤 다시 npm test를 돌리세요:",
    ...commands,
  ].join("\n");
}
