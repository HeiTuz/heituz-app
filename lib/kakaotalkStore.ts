import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { kakaoId } from "./kakaotalkCli.js";

const binding = z.object({
  chatId: kakaoId, sessionId: z.string().min(1), accountId: z.string().min(1), ownerId: kakaoId,
  cursor: kakaoId, pending: z.array(z.string()).default([]),
});
const stateSchema = z.object({ enabled: z.boolean(), binding: binding.nullable() });
export type KakaoState = z.infer<typeof stateSchema>;
export type KakaoBinding = z.infer<typeof binding>;

export class KakaoStore {
  constructor(private readonly dir: string) {}
  load(): KakaoState {
    const file = join(this.dir, "kakaotalk.json");
    return existsSync(file) ? stateSchema.parse(JSON.parse(readFileSync(file, "utf8"))) : { enabled: false, binding: null };
  }
  save(state: KakaoState) {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const file = join(this.dir, "kakaotalk.json");
    const temp = `${file}.${randomUUID()}.tmp`;
    writeFileSync(temp, JSON.stringify(state), { mode: 0o600, flag: "wx" });
    renameSync(temp, file);
  }
}
