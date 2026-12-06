import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** OS 키로 암호화한 바이트만 디스크에 쓴다. Linux 평문 백엔드는 허용하지 않는다. */
export function createCloudSecureStore({ safeStorage, directory, platform = process.platform }) {
  const check = () => {
    if (!safeStorage.isEncryptionAvailable()
      || (platform === "linux" && ["basic_text", "unknown"].includes(safeStorage.getSelectedStorageBackend()))) {
      throw Object.assign(new Error("CLOUD_SECURE_STORE_UNAVAILABLE"), { code: "CLOUD_SECURE_STORE_UNAVAILABLE" });
    }
  };
  const pathFor = origin => join(directory, `${createHash("sha256").update(origin).digest("hex")}.bin`);
  return {
    async read(origin) {
      check();
      try { return safeStorage.decryptString(await readFile(pathFor(origin))); }
      catch (error) { if (error.code === "ENOENT") return null; throw error; }
    },
    async write(origin, value) {
      check();
      const encrypted = safeStorage.encryptString(value);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const path = pathFor(origin), temporary = `${path}.tmp`;
      await writeFile(temporary, encrypted, { mode: 0o600 });
      await rename(temporary, path);
    },
    async delete(origin) { await rm(pathFor(origin), { force: true }); },
  };
}

/** 연결된 자식 프로세스만 호출한다. 웹 페이지나 renderer IPC 핸들러가 아니다. */
export function attachCloudBridge(child, { store, openBrowser }) {
  const receive = async message => {
    if (message?.channel !== "imggen2.cloud" || typeof message.id !== "string") return;
    const reply = { channel: "imggen2.cloud.reply", id: message.id };
    try {
      const origin = new URL(message.origin);
      if (origin.username || origin.password || (origin.protocol !== "https:"
        && !(origin.protocol === "http:" && origin.hostname === "127.0.0.1"))) throw Error("CLOUD_ORIGIN_INVALID");
      const key = origin.href;
      switch (message.operation) {
        case "read": reply.value = await store.read(key); break;
        case "write":
          if (typeof message.value !== "string") throw Error("CLOUD_SESSION_INVALID");
          await store.write(key, message.value); break;
        case "delete": await store.delete(key); break;
        case "open": {
          const url = new URL(message.value);
          if (url.username || url.password || (url.protocol !== "https:"
            && !(url.protocol === "http:" && url.hostname === "127.0.0.1"))) throw Error("CLOUD_LOGIN_URL_INVALID");
          await openBrowser(url.href); break;
        }
        default: throw Error("CLOUD_BRIDGE_OPERATION_INVALID");
      }
    } catch (error) { reply.code = error.code === "CLOUD_SECURE_STORE_UNAVAILABLE" ? error.code : "CLOUD_DESKTOP_OPERATION_FAILED"; }
    if (child.connected) child.send(reply, error => {
      if (error && child.connected) child.emit("error", error);
    });
  };
  child.on("message", receive);
  child.once("exit", () => child.off("message", receive));
}
