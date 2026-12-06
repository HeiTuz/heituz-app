import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { createLineReader, writeMessage } from "./rpc.mjs";
import { InstanceRegistry, prepareInstanceDir } from "./registry.mjs";
import { ProxySession } from "./session.mjs";
import { startControl } from "./control.mjs";

function argument(name) {
  const at = process.argv.indexOf(name);
  if (at < 0 || !process.argv[at + 1]) throw new Error("missing " + name);
  return process.argv[at + 1];
}

const configDir = argument("--config");
const appId = argument("--app");
const nonce = randomUUID();
await prepareInstanceDir(configDir);
const socketPath = process.platform === "win32"
  ? "\\\\.\\pipe\\imggen2-" + nonce
  : join("/tmp", "imggen2-" + nonce + ".sock");
const registry = new InstanceRegistry(configDir, appId, nonce, socketPath);
const session = new ProxySession({ configDir, appId, nonce,
  sendClient: (message) => writeMessage(process.stdout, message),
  onState: (patch) => {
    void registry.update(patch).catch((error) => process.stderr.write(`MCP instance update failed: ${error.message}\n`));
  },
});
let control = null;
let closing = false;
async function close(exitCode = 0) {
  if (closing) return;
  closing = true;
  await session.close();
  await control?.close();
  await registry.remove();
  process.exit(exitCode);
}

try {
  control = await startControl(session, socketPath);
  await registry.update(session.status());
  await session.start();
} catch (error) {
  process.stderr.write(`MCP proxy startup failed: ${error.message}\n`);
  await close(1);
}

process.stdin.on("data", createLineReader((message) => session.onClient(message), () => {}));
process.stdin.once("end", () => close(0));
process.once("SIGINT", () => close(130));
process.once("SIGTERM", () => close(143));
process.stdin.resume();
