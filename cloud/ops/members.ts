import { memberRoleSchema, memberStatusSchema } from '../../shared/cloud/members.js';
import { CloudError } from '../errors.js';
import {
  createAdminAccount,
  getMemberProfile,
  listAdminAuditLogs,
  listMemberProfiles,
  MEMBER_PROFILE_SCOPE,
  recordAdminAudit,
} from '../members.js';
import type { CloudStore } from '../store.js';
import {
  dbPathOf,
  isMain,
  openOps,
  OpsUsageError,
  parseFlags,
  processIo,
  reportFailure,
  requireFlag,
  type OpsIo,
} from './common.js';

/**
 * 회원 및 관리자 계정 운영 CLI.
 *   list --db <path> [--q <text>] [--role member|beta|admin] [--status active|suspended]
 *   get --db <path> --account <id>
 *   create-admin --db <path> --email <email> --password <pw> --name <name>
 *   set-role --db <path> --account <id> --role member|beta|admin --operator <id>
 *   set-note --db <path> --account <id> --note <text> --operator <id>
 *   audit --db <path> [--limit <n>]
 */
function executeMemberCommand(
  command: string,
  flags: ReadonlyMap<string, string>,
  store: CloudStore,
  now: () => number,
): unknown {
  if (command === 'list') {
    const q = flags.get('q')?.trim().toLowerCase() ?? '';
    const roleRaw = flags.get('role');
    const role = roleRaw ? memberRoleSchema.parse(roleRaw) : undefined;
    const statusRaw = flags.get('status');
    const status = statusRaw ? memberStatusSchema.parse(statusRaw) : undefined;
    return listMemberProfiles(store)
      .filter(m => !role || m.role === role)
      .filter(m => !status || m.status === status)
      .filter(m => !q || m.accountId.toLowerCase().includes(q) || (m.email?.toLowerCase().includes(q) ?? false) || m.displayName.toLowerCase().includes(q));
  }
  if (command === 'get') {
    const profile = getMemberProfile(store, requireFlag(flags, 'account'));
    if (!profile) throw new CloudError('MEMBER_NOT_FOUND', 404);
    return profile;
  }
  if (command === 'create-admin') {
    return createAdminAccount(store, {
      email: requireFlag(flags, 'email'),
      password: requireFlag(flags, 'password'),
      displayName: requireFlag(flags, 'name'),
    }, now);
  }
  if (command === 'set-role') {
    const accountId = requireFlag(flags, 'account');
    const role = memberRoleSchema.parse(requireFlag(flags, 'role'));
    const operatorId = requireFlag(flags, 'operator');
    const existing = getMemberProfile(store, accountId);
    if (!existing) throw new CloudError('MEMBER_NOT_FOUND', 404);
    const updated = { ...existing, role, updatedAt: now() };
    store.put(MEMBER_PROFILE_SCOPE, accountId, updated);
    recordAdminAudit(store, { operatorId, action: 'ops.set_role', targetAccountId: accountId, detail: role }, now);
    return updated;
  }
  if (command === 'set-note') {
    const accountId = requireFlag(flags, 'account');
    const adminNote = flags.get('note') ?? '';
    const operatorId = requireFlag(flags, 'operator');
    const existing = getMemberProfile(store, accountId);
    if (!existing) throw new CloudError('MEMBER_NOT_FOUND', 404);
    const updated = { ...existing, adminNote, updatedAt: now() };
    store.put(MEMBER_PROFILE_SCOPE, accountId, updated);
    recordAdminAudit(store, { operatorId, action: 'ops.set_note', targetAccountId: accountId, detail: adminNote }, now);
    return updated;
  }
  return listAdminAuditLogs(store, Math.max(1, Number(flags.get('limit') ?? '50') || 50));
}

const VALID_COMMANDS = new Set(['list', 'get', 'create-admin', 'set-role', 'set-note', 'audit']);

export function runMembersOps(
  argv: readonly string[],
  io: OpsIo,
  env: NodeJS.ProcessEnv = process.env,
  now: () => number = Date.now,
) {
  const [command, ...rest] = argv;
  if (!command || !VALID_COMMANDS.has(command)) {
    throw new OpsUsageError('사용법: list | get | create-admin | set-role | set-note | audit');
  }
  const flags = parseFlags(rest);
  const { db, store } = openOps(dbPathOf(flags, env), env, now);
  try {
    io.out(JSON.stringify(executeMemberCommand(command, flags, store, now), null, 2));
  } finally {
    db.close();
  }
}

if (isMain(import.meta.url)) {
  try {
    runMembersOps(process.argv.slice(2), processIo);
  } catch (error) {
    reportFailure(error, processIo);
  }
}
