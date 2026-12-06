import { appendAgentTurn, createAgentSession, getAgentGenerationSettings, getAgentSession, getAgentTurns, getAgentImages } from "./agentStore.js";
import { realpathSync } from "node:fs";
import { resolve, sep } from "node:path";
import { createAgentQueueItem, getAgentQueueItem } from "./agentQueueStore.js";
import { tickAgentQueueWorker } from "./agentQueueWorker.js";
import { parseAgentSlashCommand, formatAgentQuestionReply, formatAgentSlashHelp } from "./agentCommandParser.js";
import { requestAgentQuestionAnswer } from "./agentQuestionResponder.js";
import type { RuntimeContext } from "./runtimeContext.js";
import { KakaoError } from "./kakaotalkCli.js";

export type KakaoDispatchResult = { readonly reply: string; readonly queueId: string | null };
export interface KakaoAgent {
  session(id?: string): string;
  dispatch(sessionId: string, prompt: string): Promise<KakaoDispatchResult>;
  result(queueId: string): string | null;
  files?(queueId: string): readonly string[];
}

export function createKakaoAgent(ctx: RuntimeContext): KakaoAgent {
  return {
    session(id) {
      if (!id) return createAgentSession({ title: "KakaoTalk" }).id;
      if (!getAgentSession(id)) throw new KakaoError("SESSION_NOT_FOUND");
      return id;
    },
    dispatch: (sessionId, prompt) => dispatch(ctx, sessionId, prompt),
    files(queueId) {
      const item = getAgentQueueItem(queueId);
      if (!item || item.status !== "succeeded") return [];
      const images = getAgentImages(item.sessionId).filter(image => item.resultImageIds.includes(image.id));
      if (!images.length) return [];
      const root = realpathSync(ctx.config.storage.generatedDir);
      return images.map(image => {
        const file = realpathSync(resolve(root, image.filename));
        if (!file.startsWith(root + sep)) throw new KakaoError("RESULT_PATH_REJECTED");
        return file;
      });
    },
    result(queueId) {
      const item = getAgentQueueItem(queueId);
      if (!item) return "작업을 찾을 수 없습니다. 앱에서 확인해 주세요.";
      switch (item.status) {
        case "queued": case "running": return null;
        case "failed": case "canceled": return "작업이 완료되지 않았습니다. 앱에서 확인해 주세요.";
        case "succeeded": {
          const replies = getAgentTurns(item.sessionId).filter(turn => turn.role === "assistant" &&
            turn.createdAt >= (item.startedAt ?? item.createdAt) && turn.createdAt <= (item.finishedAt ?? Infinity));
          return replies.map(turn => turn.text).join("\n") || `작업 완료: 이미지 ${item.resultImageIds.length}개. 앱에서 확인해 주세요.`;
        }
      }
    },
  };
}

async function dispatch(ctx: RuntimeContext, sessionId: string, prompt: string): Promise<KakaoDispatchResult> {
  if (!getAgentSession(sessionId)) throw new KakaoError("SESSION_NOT_FOUND");
  const command = parseAgentSlashCommand(prompt);
  const options = getAgentGenerationSettings(sessionId);
  appendAgentTurn({ sessionId, role: "user", text: prompt, status: "complete" });
  if (command?.name === "help" || command?.name === "question") {
    const reply = command.name === "help" ? formatAgentSlashHelp() : command.prompt.trim()
      ? (await requestAgentQuestionAnswer(ctx, command.prompt.trim(), {
          provider: options.provider, model: options.model, reasoningEffort: options.reasoningEffort,
        })).text : formatAgentQuestionReply(command.prompt);
    appendAgentTurn({ sessionId, role: "assistant", text: reply, status: "complete" });
    return { reply, queueId: null };
  }
  const item = createAgentQueueItem({ sessionId, prompt: command ? command.prompt : prompt, options, command });
  void tickAgentQueueWorker(ctx);
  return { reply: "작업을 접수했습니다.", queueId: item.id };
}
