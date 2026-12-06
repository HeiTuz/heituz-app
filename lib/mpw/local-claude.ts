import { spawn } from 'node:child_process';
import { lstatSync, statSync, realpathSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { MpwError, parseMpwFinal, type PromptEnhancer } from './service.js';
import { validateMpwReferences, validMpwInput, referenceImageInfo, mpwReferenceTask, type MpwReference } from './references.js';
import { isMpwReleaseVersion } from './bundle.js';
import type { MpwDirection } from './target.js';

export interface ClaudeEnhancementPlan {
  executable: string; args: readonly string[]; cwd: string; stdin: string;
  env: NodeJS.ProcessEnv; shell: false; signal?: AbortSignal;
}
export type ClaudeEnhancementProcess = (plan: ClaudeEnhancementPlan) => Promise<string>;
const failure = () => new Error('Claude 로컬 MPW 처리가 실패했습니다. 생성은 중단됩니다.');
const guarded = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_BASE_URL',
  'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY',
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy'];

/** Capture bounded final text in memory. Stderr and transcripts are never logged. */
export const runClaudeEnhancementProcess: ClaudeEnhancementProcess = plan => new Promise((resolve, reject) => {
  if (plan.signal?.aborted) { reject(failure()); return; }
  let done = false, aborted = false, output = Buffer.alloc(0);
  const child = spawn(plan.executable, [...plan.args], { cwd: plan.cwd, shell: false,
    env: plan.env, stdio: ['pipe', 'pipe', 'ignore'] });
  let killTimer: NodeJS.Timeout | undefined;
  const finish = (ok: boolean) => {
    if (done) return; done = true; clearTimeout(timer); clearTimeout(killTimer); plan.signal?.removeEventListener('abort', abort);
    const text = ok ? output.toString('utf8') : ''; output = Buffer.alloc(0);
    if (ok) resolve(text); else reject(failure());
  };
  const abort = () => {
    if (done || aborted) return; aborted = true; output = Buffer.alloc(0);
    child.kill('SIGTERM');
    killTimer = setTimeout(() => { child.kill('SIGKILL'); finish(false); }, 2000);
  };
  const timer = setTimeout(abort, 300000);
  plan.signal?.addEventListener('abort', abort, { once: true });
  child.stdout.on('data', (bytes: Buffer) => {
    if (aborted || done) return;
    if (output.length + bytes.length > 32768) { abort(); return; }
    output = Buffer.concat([output, bytes]);
  });
  child.once('error', () => finish(false));
  child.once('close', code => finish(code === 0 && !aborted));
  child.stdin.on('error', abort);
  child.stdin.end(plan.stdin, 'utf8');
});

function regular(path: string): boolean { return lstatSync(path).isFile() && realpathSync(path) === path; }
function fingerprint(path: string): string { return createHash('sha256').update(readFileSync(path)).digest('hex'); }

// Flat on purpose: the API refuses a top-level anyOf in --json-schema (400); parseMpwFinal still requires ready + finalPrompt.
const schema = JSON.stringify({ type: 'object', properties: {
  status: { type: 'string', enum: ['ready', 'needs-input'] },
  finalPrompt: { type: 'string', minLength: 1, maxLength: 4000 },
}, required: ['status'], additionalProperties: false });

function buildPlan(host: { cli: string; pluginRoot: string }, work: string, input: string, model: string, signal?: AbortSignal, references: readonly MpwReference[] = [], files: readonly string[] = [], direction?: MpwDirection): ClaudeEnhancementPlan {
  return { executable: host.cli,
    args: ['--print', '--input-format', 'text', '--output-format', 'json', '--json-schema', schema, '--model', model,
      '--no-session-persistence', '--plugin-dir', host.pluginRoot, '--tools', 'Read,Skill',
      '--permission-mode', 'dontAsk', '--permission-prompts', 'none',
      '--setting-sources', '', '--settings', '{"disableAllHooks":true}', '--no-chrome',
      '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'],
    cwd: work, shell: false, ...(signal ? { signal } : {}),
    stdin: '/mpw:mpw\nUse the installed MPW skill to write and review this image request. '
      + 'Preserve intent, exact copy, language, quantity, and scope. Do not generate images or modify files. '
      + 'Return JSON {"status":"ready","finalPrompt":"complete final prompt"} only, or {"status":"needs-input"} for an unresolved essential conflict. '
      + 'Do not include skill instructions, source paths, review notes, or raw input as a separate field.\n'
      + (references.length ? 'Use the Read tool to inspect every reference file listed below, in order, before writing the final prompt. Files are in this private workdir. Retain each supplied role/name; do not invent unspecified roles or requested changes. If any file cannot be inspected or essential roles conflict, return needs-input.\n'
        + JSON.stringify({ task: mpwReferenceTask(input, references, direction), referenceFiles: files.map((file, index) => ({ file, index: index + 1, role: references[index]!.role, name: references[index]!.name })) }) : JSON.stringify({ request: input, ...(direction ? { direction } : {}) })),
    env: { HOME: homedir(), PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR: tmpdir(), LANG: 'en_US.UTF-8' } };
}

function finalFromClaude(response: string): string {
  const result = JSON.parse(response) as { type?: string; subtype?: string; is_error?: boolean; structured_output?: unknown };
  if (result.type !== 'result' || result.subtype !== 'success' || result.is_error !== false || !result.structured_output) throw failure();
  return parseMpwFinal(JSON.stringify(result.structured_output));
}

const pluginFiles = (pluginRoot: string) => ({ manifest: join(pluginRoot, '.claude-plugin/plugin.json'),
  skill: join(pluginRoot, 'skills/mpw/SKILL.md'), license: join(pluginRoot, 'LICENSE') });

/**
 * What this lane requires of a plugin directory before it is handed to the CLI: regular files at their real paths, and a
 * plugin.json that is MPW of exactly `expectedVersion` under MIT with the default skills directory. `pluginRoot` must be a
 * real path. Asked here for every enhancer and before a downloaded MPW is activated (compat.ts), so the two cannot differ.
 */
export function claudePluginIdentityOk(pluginRoot: string, expectedVersion: string): boolean {
  const { manifest, skill, license } = pluginFiles(pluginRoot);
  try {
    if (!isMpwReleaseVersion(expectedVersion) || !regular(manifest) || !regular(skill) || !regular(license)) return false;
    const metadata = JSON.parse(readFileSync(manifest, 'utf8'));
    // Claude's installed MPW manifest uses the default skills/ directory.
    return metadata.name === 'mpw' && metadata.version === expectedVersion && metadata.license === 'MIT'
      && readFileSync(license, 'utf8').startsWith('MIT License') && (metadata.skills === undefined || metadata.skills === './skills/');
  } catch { return false; }
}

/**
 * The MPW plugin directory is passed by reference with --plugin-dir. `expectedVersion` is the version the caller's source
 * of that directory stands for (a verified bundle's pin): a plugin.json of any other version is not that plugin, so no
 * enhancer is made. No list of releases lives here, so a newer MPW needs no change in this file. The form a version must
 * have is the one bundle verification uses, so this lane and the server loader accept and refuse the same versions.
 * `verify` (when given) re-checks the whole directory against its pinned manifest right before every run; a failure stops
 * the run before the CLI starts.
 */
export function createLocalClaudeEnhancer(host: { cli: string; pluginRoot: string; expectedVersion: string; verify?: () => Promise<void> },
  run: ClaudeEnhancementProcess = runClaudeEnhancementProcess): PromptEnhancer | undefined {
  const { manifest, skill, license } = pluginFiles(host.pluginRoot);
  let cliTarget: string, manifestHash: string, skillHash: string, licenseHash: string;
  try {
    if (guarded.some(key => Object.hasOwn(process.env, key)) || !statSync(host.cli).isFile() || !(statSync(host.cli).mode & 0o111)
      || !claudePluginIdentityOk(host.pluginRoot, host.expectedVersion)) return undefined;
    cliTarget = realpathSync(host.cli); manifestHash = fingerprint(manifest); skillHash = fingerprint(skill); licenseHash = fingerprint(license);
  } catch { return undefined; }
  return {
    supportsReferences: true,
    async enhance({ input, model, signal, references, direction }) {
      const refs = validateMpwReferences(references);
      validMpwInput(input, refs);
      if (!model || model.length > 120 || !/^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/.test(model)
        || guarded.some(key => Object.hasOwn(process.env, key))) throw failure();
      try {
        if (realpathSync(host.cli) !== cliTarget || !regular(manifest) || !regular(skill)
          || fingerprint(manifest) !== manifestHash || fingerprint(skill) !== skillHash || fingerprint(license) !== licenseHash) throw failure();
      } catch { throw failure(); }
      try { await host.verify?.(); } catch { throw new MpwError('MPW_ASSET_UNAVAILABLE', '사용 중인 MPW 지침을 확인할 수 없습니다. 생성은 실행되지 않았습니다.'); }
      const work = await mkdtemp(join(tmpdir(), 'heituz-claude-mpw-'));
      try {
        const files: string[] = [];
        for (const [index, ref] of refs.entries()) {
          signal?.throwIfAborted();
          const { base64, mimeType } = referenceImageInfo(ref.dataUrl);
          const file = join(work, `reference-${index + 1}.${mimeType.slice(6)}`);
          await writeFile(file, Buffer.from(base64, 'base64'), { mode: 0o600, flag: 'wx' });
          files.push(file);
        }
        signal?.throwIfAborted();
        const response = await run(buildPlan(host, work, input, model, signal, refs, files, direction));
        signal?.throwIfAborted();
        return { finalPrompt: finalFromClaude(response) };
      } catch (error) { if (error instanceof MpwError && error.code === 'MPW_NEEDS_INPUT') throw error; throw failure(); }
      finally { await rm(work, { recursive: true, force: true }); }
    },
  };
}
