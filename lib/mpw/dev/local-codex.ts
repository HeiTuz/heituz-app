import { spawn } from 'node:child_process';
import { lstatSync, statSync, realpathSync, readFileSync } from 'node:fs';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { readRegularFile } from './regular-file.js';
import type { PromptEnhancer } from '../service.js';

export interface EnhancementProcessPlan {
  executable: string; args: readonly string[]; cwd: string; stdin: string;
  env: NodeJS.ProcessEnv; shell: false; signal?: AbortSignal; timeoutMs?: number;
}
export type EnhancementProcess = (plan: EnhancementProcessPlan) => Promise<void>;
const failure = () => new Error('로컬 MPW 처리가 실패했습니다. 생성은 중단됩니다.');
const guarded = ['OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_ACCESS_TOKEN', 'CODEX_HOME', 'OPENAI_BASE_URL',
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy'];
const schema = { type: 'object', properties: { finalPrompt: { type: 'string', minLength: 1, maxLength: 4000 } },
  required: ['finalPrompt'], additionalProperties: false };

/** Raw stdin and CLI transcripts are never written to app logs or project storage. */
export const runEnhancementProcess: EnhancementProcess = plan => new Promise((resolve, reject) => {
  if (plan.signal?.aborted) { reject(failure()); return; }
  let done = false, aborted = false;
  const child = spawn(plan.executable, [...plan.args], { cwd: plan.cwd, shell: false,
    env: plan.env, stdio: ['pipe', 'ignore', 'ignore'] });
  let killTimer: NodeJS.Timeout | undefined;
  const finish = (ok: boolean) => {
    if (done) return; done = true; clearTimeout(timer); clearTimeout(killTimer); plan.signal?.removeEventListener('abort', abort);
    if (ok) resolve(); else reject(failure());
  };
  const abort = () => {
    if (done || aborted) return; aborted = true;
    child.kill('SIGTERM');
    killTimer = setTimeout(() => { child.kill('SIGKILL'); finish(false); }, 2000);
  };
  const timer = setTimeout(abort, plan.timeoutMs ?? 300000);
  plan.signal?.addEventListener('abort', abort, { once: true });
  child.once('error', () => finish(false));
  child.once('close', code => finish(code === 0 && !aborted));
  child.stdin.on('error', abort);
  child.stdin.end(plan.stdin, 'utf8');
});

function regular(path: string): boolean {
  return lstatSync(path).isFile() && realpathSync(path) === path;
}
function fingerprint(path: string): string { return createHash('sha256').update(readFileSync(path)).digest('hex'); }

/** Developer-only installed-plugin bridge, never imported by the customer main entry. */
export function createLocalCodexEnhancer(host: { cli: string; pluginRoot: string },
  run: EnhancementProcess = runEnhancementProcess): PromptEnhancer | undefined {
  const manifest = join(host.pluginRoot, '.codex-plugin/plugin.json');
  const skill = join(host.pluginRoot, 'skills/mpw/SKILL.md');
  let cliTarget: string, manifestHash: string, skillHash: string;
  try {
    if (!statSync(host.cli).isFile() || !(statSync(host.cli).mode & 0o111) || !regular(manifest) || !regular(skill)) return undefined;
    const metadata = JSON.parse(readFileSync(manifest, 'utf8'));
    if (metadata.name !== 'mpw' || metadata.skills !== './skills/' || !['3.3.3', '3.3.7'].includes(metadata.version)) return undefined;
    cliTarget = realpathSync(host.cli); manifestHash = fingerprint(manifest); skillHash = fingerprint(skill);
  } catch { return undefined; }
  return {
    async enhance({ input, model, signal }) {
      if (!model || model.length > 120 || !/^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/.test(model)
        || !input.trim() || input.length > 4000 || input.includes('\0') || guarded.some(key => Object.hasOwn(process.env, key))) throw failure();
      try {
        if (realpathSync(host.cli) !== cliTarget || !regular(manifest) || !regular(skill)
          || fingerprint(manifest) !== manifestHash || fingerprint(skill) !== skillHash) throw failure();
      } catch { throw failure(); }
      const work = await mkdtemp(join(tmpdir(), 'heituz-mpw-'));
      try {
        const output = join(work, 'final.json'), schemaPath = join(work, 'output-schema.json');
        await writeFile(schemaPath, JSON.stringify(schema), { mode: 0o600, flag: 'wx' });
        // Invoke the existing installed skill. This is task delivery, not copied MPW doctrine.
        const request = '$mpw:mpw\nImprove the following image-generation request using the installed MPW skill. '
          + 'Return only the final prompt in the required output schema. Do not generate images or modify files.\n'
          + JSON.stringify({ request: input });
        await run({ executable: host.cli, args: ['exec', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only',
          '--model', model, '--config', 'model_provider="openai"', '--config', 'forced_login_method="chatgpt"',
          '--cd', work,
          '--output-schema', schemaPath, '--output-last-message', output, '--color', 'never', '-'],
          cwd: work, shell: false, ...(signal ? { signal } : {}), stdin: request,
          env: { HOME: homedir(), PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR: tmpdir(), LANG: 'en_US.UTF-8' } });
        const result = JSON.parse((await readRegularFile(output, 32768)).toString('utf8'));
        if (!result || typeof result !== 'object' || Array.isArray(result) || Object.keys(result).join(',') !== 'finalPrompt'
          || typeof result.finalPrompt !== 'string' || !result.finalPrompt.trim() || result.finalPrompt.length > 4000 || result.finalPrompt.includes('\0')) throw failure();
        return { finalPrompt: result.finalPrompt };
      } catch { throw failure(); }
      finally { await rm(work, { recursive: true, force: true }); }
    },
  };
}
