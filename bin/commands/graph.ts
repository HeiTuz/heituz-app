import { writeFile } from "node:fs/promises";
import { errInfo } from "../../lib/errInfo.js";
import { nodeCatalog } from "../../shared/workflow/catalog.js";
import { laneBillingTable } from "../../lib/laneBilling.js";
import { canvasGraphToWorkflow } from "../../shared/workflow/fromCanvas.js";
import { validateAgentWorkflow } from "../../shared/workflow/parameters.js";
import { parseArgs, type ParsedArgs } from "../lib/args.js";
import { resolveServer } from "../lib/client.js";
import { fail, json, out, exitCodeForError, exitFlushed } from "../lib/output.js";
import { checkGraphRun, executeGraphRun } from "../lib/graphRun.js";
import {
  GraphCliError, checkedWorkflow, graphErrorExtra, planGraphSession, readGraphDocument,
  savedGraphSession, saveGraphWorkflow,
} from "../lib/graphCli.js";

/** Which lanes bill what, and the rule for the credit ones (the same gate heituz gen/edit and workflow run apply). */
const laneGuide = () => ({
  billing: laneBillingTable(),
  subscription: "billing:subscription lanes (oauth, grok) use the user's own account limits and need no cap.",
  credits: "billing:credits lanes (fal, kie) spend credits. Read the price with heituz_workflow_plan (spendCapRequired, spend), tell the user, and pass the cap they approve as spendCap; generate and edit on such a lane are refused without one. billing:dev lanes are development paths.",
});

export const GRAPH_HELP = `
  heituz graph <subcommand> [options]

  catalog [--json]                         노드 타입·포트·파라미터·실행 범위 조회
  validate <file.json|-> [--json]           논리 워크플로 검증 (유효 0, 문제 2)
  save <file.json|-> [--session <id>] [--title <t>] [--json]
                                          검증 후 세션 생성 또는 기존 세션에 If-Match 저장
  plan --session <id> [--targets a,b] [--json]
                                          저장 그래프 dryRun; 기본 대상은 최종 이미지 노드
  export --session <id> [-o, --out <file>] [--json]
                                          세션을 imggen2.workflow/1 JSON으로 내보내기
  run <file.json|-> [--session <id>] [--out-dir <dir>] [--yes] [--json]
                                          기본 dry-run; --yes로 이미지→Grok 영상→저장 동기 실행

  모든 명령: --server <url>, --json, -h/--help
  file 대신 -를 쓰면 stdin JSON을 읽습니다.
  heituz workflow run --session <id> --graph-version <n> --target <a,b>
    --request-id <id> --plan-hash <hash> [--spend-cap <n>] --json
  위 명령에 plan 결과를 전달하면 이미지 계획을 시작합니다.
  heituz workflow video --session <id> --node <nodeId> [--run <requestId>] --json
  Grok 영상 노드는 workflow video로 따로 실행합니다. 예전 fal 영상 노드(video.fal)는 읽기만 하고 새로 만들거나 실행하지 않습니다.
  export는 exposed와 좌표 외 UI 확장 정보를 보존하지 않습니다.
  세그먼트 분해 노드(image.segment)는 앱에서만 실행합니다. 레이어 분해 노드(image.layers)는 예전 저장본만 읽고 새로 만들거나 실행하지 않습니다. run은 단계에 app-only/skipped로만 싣고,
  결과가 없는 분해 노드를 읽는 노드가 있으면 유료 단계 전에 DERIVED_NODE_NOT_RUN으로 멈춥니다.
  선택 노드(image.pick)도 앱에서만 고릅니다. 저장된 선택이 분해 노드의 현재 결과와 맞지 않거나(낡음·미결합) 비어 있으면
  그 이미지를 읽는 노드는 같은 코드로 멈춥니다. CLI는 선택을 대신 하지 않습니다.
`;

const COMMON_FLAGS = {
  json: { type: "boolean" }, server: { type: "string" }, help: { short: "h", type: "boolean" },
};
const FLAGS = {
  catalog: COMMON_FLAGS,
  validate: COMMON_FLAGS,
  save: { ...COMMON_FLAGS, session: { type: "string" }, title: { type: "string" } },
  plan: { ...COMMON_FLAGS, session: { type: "string" }, targets: { type: "string" } },
  export: { ...COMMON_FLAGS, session: { type: "string" }, out: { short: "o", type: "string" } },
  run: { ...COMMON_FLAGS, session: { type: "string" }, "out-dir": { type: "string" },
    yes: { type: "boolean" }, data: { type: "string" } },
} as const;

function commandArgs(sub: string, argv: string[]): ParsedArgs {
  if (!Object.hasOwn(FLAGS, sub)) throw new GraphCliError("INVALID_ARGUMENT", `unknown graph subcommand: ${sub}`);
  const flags = Object.entries(FLAGS).find(([name]) => name === sub)?.[1] ?? COMMON_FLAGS;
  const args = parseArgs(argv, { flags });
  if (args._unknown.length) throw new GraphCliError("UNKNOWN_OPTION", `unknown option: ${args._unknown[0]}`);
  for (const key of args._present) {
    if (key === "json" || key === "help" || key === "yes") continue;
    const value = args[key];
    if (typeof value !== "string" || !value.trim() || value.startsWith("--")) {
      throw new GraphCliError("INVALID_ARGUMENT", `--${key} requires a value`);
    }
  }
  const count = sub === "validate" || sub === "save" || (sub === "run" && !args.data && !(args.session && args.positional.length === 0)) ? 1 : 0;
  if (!args.help && args.positional.length !== count) {
    throw new GraphCliError("INVALID_ARGUMENT", `usage: heituz graph ${sub}${count ? " <file.json|->" : ""}`);
  }
  return args;
}

async function graphRun(args: ParsedArgs) {
  const document: unknown = typeof args.data === "string" ? JSON.parse(args.data)
    : args.positional[0] ? await readGraphDocument(args.positional[0]) : undefined;
  if (document === undefined && typeof args.session !== "string") {
    throw new GraphCliError("INVALID_ARGUMENT", "graph run requires a workflow or --session");
  }
  if (document !== undefined) checkGraphRun(checkedWorkflow(document));
  const server = await resolveServer({ serverFlag: args.server });
  return executeGraphRun(server.base, document, {
    ...(typeof args.session === "string" ? { sessionId: args.session } : {}),
    ...(typeof args["out-dir"] === "string" ? { outDir: args["out-dir"] } : {}),
    confirm: Boolean(args.yes),
  });
}

function sessionOf(args: ParsedArgs): string {
  if (typeof args.session !== "string" || !args.session.trim()) {
    throw new GraphCliError("INVALID_ARGUMENT", "--session <id> is required");
  }
  return args.session;
}

async function executeGraph(sub: string, args: ParsedArgs): Promise<unknown> {
  if (sub === "catalog") return { ...nodeCatalog(), lanes: laneGuide() };
  if (sub === "validate" || sub === "save") {
    const doc = await readGraphDocument(args.positional[0] ?? "-");
    if (sub === "validate") {
      const validation = validateAgentWorkflow(doc);
      if (!validation.ok) checkedWorkflow(doc);
      return validation;
    }
    const workflow = checkedWorkflow(doc);
    const server = await resolveServer({ serverFlag: args.server });
    return { ok: true, ...await saveGraphWorkflow(server.base, workflow,
      typeof args.session === "string" ? args.session : undefined, typeof args.title === "string" ? args.title : undefined) };
  }
  const sessionId = sessionOf(args);
  const server = await resolveServer({ serverFlag: args.server });
  if (sub === "plan") return { ok: true, ...await planGraphSession(server.base, sessionId,
    typeof args.targets === "string" ? args.targets : undefined) };
  const saved = await savedGraphSession(server.base, sessionId);
  const workflow = canvasGraphToWorkflow(saved.graph);
  if (typeof args.out === "string") {
    await writeFile(args.out, JSON.stringify(workflow, null, 2) + "\n", "utf8");
    return { ok: true, path: args.out, workflow };
  }
  return workflow;
}

export async function runGraph(argv: string[]): Promise<void> {
  const sub = argv[0];
  if (!sub || sub === "--help" || sub === "-h") { out(GRAPH_HELP); return; }
  let result: unknown;
  let exitCode = 0;
  let asJson = argv.includes("--json");
  try {
    const args = commandArgs(sub, argv.slice(1));
    asJson = Boolean(args.json);
    if (args.help) { out(GRAPH_HELP); return; }
    if (sub === "run") {
      const answer = await graphRun(args);
      result = answer.result; exitCode = answer.exitCode;
    } else result = await executeGraph(sub, args);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    const info = errInfo(error);
    return fail({ json: asJson, code: info.code ?? "REQUEST_FAILED", message: info.message,
      extra: graphErrorExtra(error), exitCode: error instanceof GraphCliError ? error.exitCode
        : error instanceof SyntaxError ? 2 : exitCodeForError(error) });
  }
  if (asJson) json(result);
  else out(JSON.stringify(result, null, 2));
  if (exitCode !== 0) exitFlushed(exitCode);
}
