import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

async function writeAtomic(file, value) {
  const temporary = file + "." + process.pid + ".tmp";
  await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  await rename(temporary, file);
}

export class InstanceRegistry {
  constructor(configDir, appId, nonce, socket) {
    this.file = join(configDir, "mcp", "instances", nonce + ".json");
    this.record = { v: 1, nonce, pid: process.pid, startedAt: new Date().toISOString(), appId, socket };
    this.queue = Promise.resolve();
  }

  update(patch) {
    Object.assign(this.record, patch);
    this.queue = this.queue.catch(() => {}).then(() => writeAtomic(this.file, this.record));
    return this.queue;
  }

  async remove() {
    await this.queue.catch(() => {});
    try { await unlink(this.file); }
    catch (error) { if (error?.code !== "ENOENT") throw error; }
  }
}

export async function readLaunch(configDir) {
  const file = join(configDir, "mcp", "launch.json");
  return JSON.parse(await readFile(file, "utf8"));
}

export async function prepareInstanceDir(configDir) {
  const dir = join(configDir, "mcp", "instances");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  return dir;
}
