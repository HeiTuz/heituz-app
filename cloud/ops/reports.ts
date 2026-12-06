import {
  listAbuseReports,
  listAccountSuspensions,
  reportActionSchema,
  reportStatusSchema,
  reviewAbuseReport,
  suspendAccount,
  unsuspendAccount,
} from '../reports.js';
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
 * 신고 검토 및 계정 정지/해제 운영 CLI.
 *   list --db <path> [--status open|reviewing|resolved|dismissed]
 *   review --db <path> --report <id> --status reviewing|resolved|dismissed --operator <id> [--action none|warn|suspend] [--resolution <text>]
 *   suspend --db <path> --account <id> --reason <text> --operator <id> [--report <id>]
 *   unsuspend --db <path> --account <id> --operator <id> [--reason <text>]
 *   suspensions --db <path> [--active-only 1]
 */
function parseReview(flags: ReadonlyMap<string, string>) {
  const rawStatus = requireFlag(flags, 'status');
  const parsedStatus = reportStatusSchema.exclude(['open']).safeParse(rawStatus);
  if (!parsedStatus.success) {
    throw new OpsUsageError('--status 는 reviewing|resolved|dismissed 중 하나여야 한다');
  }
  const rawAction = flags.get('action');
  const parsedAction = rawAction === undefined ? undefined : reportActionSchema.safeParse(rawAction);
  if (parsedAction && !parsedAction.success) {
    throw new OpsUsageError('--action 은 none|warn|suspend 중 하나여야 한다');
  }
  const resolution = flags.get('resolution')?.trim();
  return {
    reportId: requireFlag(flags, 'report'),
    status: parsedStatus.data,
    operatorId: requireFlag(flags, 'operator'),
    ...(parsedAction?.success ? { action: parsedAction.data } : {}),
    ...(resolution ? { resolution } : {}),
  };
}

function executeCommand(
  command: string,
  flags: ReadonlyMap<string, string>,
  store: CloudStore,
  now: () => number,
): unknown {
  if (command === 'list') {
    const raw = flags.get('status');
    const status = raw === undefined ? undefined : reportStatusSchema.safeParse(raw);
    if (status && !status.success) throw new OpsUsageError('--status 값이 올바르지 않다');
    return listAbuseReports(store, status?.success ? status.data : undefined);
  }
  if (command === 'review') return reviewAbuseReport(store, parseReview(flags), now);
  if (command === 'suspend') {
    const reportId = flags.get('report')?.trim();
    return suspendAccount(store, {
      accountId: requireFlag(flags, 'account'),
      reason: requireFlag(flags, 'reason'),
      operatorId: requireFlag(flags, 'operator'),
      ...(reportId ? { reportId } : {}),
    }, now);
  }
  if (command === 'unsuspend') {
    const reason = flags.get('reason')?.trim();
    return unsuspendAccount(store, {
      accountId: requireFlag(flags, 'account'),
      operatorId: requireFlag(flags, 'operator'),
      ...(reason ? { reason } : {}),
    }, now);
  }
  return listAccountSuspensions(store, flags.get('active-only') === '1');
}

const VALID_COMMANDS = new Set(['list', 'review', 'suspend', 'unsuspend', 'suspensions']);

export function runReportsOps(
  argv: readonly string[],
  io: OpsIo,
  env: NodeJS.ProcessEnv = process.env,
  now: () => number = Date.now,
) {
  const [command, ...rest] = argv;
  if (!command || !VALID_COMMANDS.has(command)) {
    throw new OpsUsageError('사용법: list | review | suspend | unsuspend | suspensions');
  }
  const flags = parseFlags(rest);
  const { db, store } = openOps(dbPathOf(flags, env), env, now);
  try {
    io.out(JSON.stringify(executeCommand(command, flags, store, now), null, 2));
  } finally {
    db.close();
  }
}

if (isMain(import.meta.url)) {
  try { runReportsOps(process.argv.slice(2), processIo); }
  catch (error) { process.exitCode = reportFailure(error, processIo); }
}
