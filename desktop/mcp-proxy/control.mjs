import { createServer } from "node:net";
import { chmod, unlink } from "node:fs/promises";
import { createLineReader, writeMessage } from "./rpc.mjs";

async function answer(session, request) {
  const { id, method, params = {} } = request;
  if (params.appId !== undefined && params.appId !== session.appId) {
    const error = new Error("control appId does not match");
    error.code = "app_mismatch";
    throw error;
  }
  if (method === "hello" || method === "status") return { id, ok: true, ...session.status() };
  if (method === "drain") return { id, ok: true, ...await session.drain(Number(params.leaseMs) || 30_000) };
  if (method === "resume") return { id, ok: true, ...await session.resume() };
  const error = new Error("unknown control method: " + method);
  error.code = "unknown_method";
  throw error;
}

export async function startControl(session, socketPath) {
  try { await unlink(socketPath); } catch (error) { if (error?.code !== "ENOENT") throw error; }
  const sockets = new Set();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    socket.on("data", createLineReader(async (request) => {
      try { writeMessage(socket, await answer(session, request)); }
      catch (error) {
        writeMessage(socket, { id: request.id, ok: false,
          error: { code: error.code ?? "control_error", message: error.message } });
      }
    }, () => {}));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, resolve);
  });
  if (process.platform !== "win32") await chmod(socketPath, 0o600);
  return {
    async close() {
      const closed = new Promise((resolve) => server.close(resolve));
      for (const socket of sockets) socket.destroy();
      await closed;
      try { await unlink(socketPath); } catch (error) { if (error?.code !== "ENOENT") throw error; }
    },
  };
}
