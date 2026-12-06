import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/**
 * A synthetic MPW bundle in the shape of resources/mpw (manifest.json + plugin/), with a manifest that matches it and the pin the
 * runtime must be given. No real MPW text: tests write marker content and check what reaches a model.
 *
 *   const source = await writeMpwFixtureBundle(root, { files: { 'skills/mpw/SKILL.md': '...' }, omit: ['skills/mpw/references/image/from-image.md'] });
 *   await loadInstalledMpwPolicy(source);
 */
export const MIT = 'MIT License\n\nCopyright SYNTHETIC FIXTURE\n\nPermission is hereby granted, free of charge';

export function fixtureFiles({ version = '3.3.13', license = 'MIT', reference = false } = {}) {
  const files = {
    '.codex-plugin/plugin.json': JSON.stringify({ name: 'mpw', version, license }),
    '.claude-plugin/plugin.json': JSON.stringify({ name: 'mpw', version, license }),
    LICENSE: MIT,
    'skills/mpw/LICENSE': MIT,
    'skills/mpw/SKILL.md': `---\nversion: "${version}"\n---\n## 작성과 검수\nCANARY_MPWPOLICY Compare omissions/additions/contradictions before delivery.`,
    'skills/mpw/references/image/surface-contracts.md': '## 2. S2\nCANARY_S2\n## 3. S3\nEXCLUDED_WEB_RULE\n## 4. 파라미터\nCANARY_PARAMETER\n### 4.1 색상\nEXCLUDED_SPECIALIZED_RULE',
  };
  if (reference) {
    files['skills/mpw/references/image/from-image.md'] = '## 1. 입력 역할\nCANARY_ROLES\n## 2. x\nEXCLUDED_VISION\n## 3. 관찰 레코드\n### 3.2 상태\nCANARY_STATE\n### 3.3 축\n## 5. 참조의 유지\nCANARY_PRESERVE\n## 6. 컴파일';
  }
  return files;
}

/** The bundle in memory: the manifest text, the plugin files by path and the pin. `files` adds or replaces, `omit` removes. */
export function buildMpwFixtureBundle({ version = '3.3.13', license = 'MIT', reference = false, files = {}, omit = [], manifestVersion = version } = {}) {
  const all = { ...fixtureFiles({ version, license, reference }), ...files };
  for (const name of omit) delete all[name];
  const entries = Object.keys(all).sort().map(path => {
    const bytes = Buffer.from(all[path]);
    return { path, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length };
  });
  const manifest = `${JSON.stringify({ schema: 'imggen2.mpw-bundle/1', version: manifestVersion, license: 'MIT', source: { tag: `v${version}` }, files: entries }, null, 2)}\n`;
  return { manifest, files: all, pin: { version, manifestSha256: createHash('sha256').update(manifest).digest('hex') } };
}

/**
 * Writes the bundle under `root` and returns { root, pin } for verifyMpwBundle / the loaders.
 * @param {string} root
 * @param {Parameters<typeof buildMpwFixtureBundle>[0]} [options]
 */
export async function writeMpwFixtureBundle(root, options = {}) {
  const { manifest, files, pin } = buildMpwFixtureBundle(options);
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'manifest.json'), manifest);
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, 'plugin', path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return { root, pin };
}
