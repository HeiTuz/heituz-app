// Top-level CLI help, kept out of bin/imggen2.ts so the dispatcher stays small.

export function renderHelp(pkg: { name: string; version: string }): string {
  return `
  ${pkg.name} v${pkg.version} — GPT Image 2 Generator

  Usage: heituz <command> [options]

  Generation workflow:
    Image/video jobs run on the server. For multiple candidates, prefer
    'heituz gen -n <N>' or 'heituz multimode <prompt>' instead of repeating
    one-image prompts. Start independent CLI jobs concurrently when needed;
    use 'heituz ps --json' to monitor requestIds and 'heituz cancel <id>' to stop.

  Server commands:
    serve [--dev] [--force]  Start the server (--force allows a second instance)
    setup          Choose providers and sign in (interactive)
    login          Sign in with ChatGPT for GPT OAuth (--device for headless)
    status         Show current configuration status
    doctor         Diagnose environment and setup
    open           Open web UI in browser
    reset          Reset configuration

  Client commands (require a running 'heituz serve'):
    gen <prompt>   Generate image(s) from prompt  (heituz gen --help)
    video <prompt> Generate video via Grok        (heituz video --help)
    edit <file>    Edit an existing image         (heituz edit --help)
    ls             List recent history            (heituz ls --help)
    show <name>    Show one history item          (heituz show --help)
    session <sub>  Session/graph CRUD             (heituz session --help)
    history <sub>  History write-ops              (heituz history --help)
    prompt <sub>   Prompt library + folders + import (heituz prompt --help)
    multimode <prompt>   Multi-image SSE generation (heituz multimode --help)
    node <sub>     Node-mode generate/show          (heituz node --help)
    run status <id>  How a generation request ended      (heituz run --help)
    workflow <sub>   Plan and run a saved workflow      (heituz workflow --help)
    graph run <file|-> [--yes] [--out-dir <dir>]  그래프 동기 실행 (기본 dry-run)
    graph <sub>    Catalog/validate/save/plan/export JSON graphs (heituz graph --help)
    assets <sub>   List library assets, folders and tags (heituz assets --help)
    presets list   Browse preset feed              (heituz presets --help)
    annotate <sub> Image annotations CRUD           (heituz annotate --help)
    canvas-versions <sub>  Canvas version save/update (heituz canvas-versions --help)
    metadata <file>  Read embedded metadata
    comfy <sub>    ComfyUI workflow export          (heituz comfy --help)
    ps             List active jobs               (heituz ps --help)
    cancel <id>    Mark an in-flight job canceled (heituz cancel --help)
    inflight <sub> Inflight jobs (ls / rm)         (heituz inflight --help)
    storage <sub>  Storage status / open-dir       (heituz storage --help)
    backfill-thumbs  Generate missing thumbnails for gallery performance
    billing        API usage / quota
    providers      Configured providers
    oauth <sub>    GPT OAuth proxy status              (heituz oauth --help)
    gpt <sub>      ChatGPT OAuth login/status/logout (heituz gpt --help)
    grok <sub>     xAI OAuth login/status/logout    (heituz grok --help)
    config <sub>   Config get/set/ls/path/rm       (heituz config --help)
    defaults <sub> Inspect/change model defaults   (heituz defaults --help)
    models         List available lane models      (heituz models --help)
    capabilities   Agent capability metadata       (heituz capabilities --help)
    tools          Machine tool contracts for agents (heituz tools --help)
    mcp            MCP stdio server for agents      (heituz mcp --help)
    ping           Ping running server / check health
    start          Start the server in the background (heituz start --help)
    stop           Stop the running server safely (heituz stop --help)
    restart        Stop, then start in the background again
    logs           Show the background server log (-n N, -f)
    status --runtime  Who runs the server: pid, url, launcher (--json)
    service        Background service management (install/status/... ; -h)

  Local commands (no running server needed):
    vectorize <image>  Trace a raster image into SVG   (heituz vectorize --help)
    graph catalog / validate <file.json|->  Inspect/validate workflows offline

  Options:
    -v, --version  Show version
    -h, --help     Show help
    --            End options; following text is passed to the command

  Agents:
    Register 'heituz mcp' in Codex, Claude Code or Grok CLI.
    See README: 에이전트(Codex·Claude Code·Grok CLI)에서 쓰기.
    Inspect status --json, models --json and defaults --json before generation.

  Server-aware subcommands accept:
    --server <url>       Override discovered server URL
    IMGGEN2_SERVER          Same as --server for client commands
    <config dir>/server.json Auto-discovery file written by 'heituz serve'
    IMGGEN2_CONFIG_DIR      Override config directory
    IMGGEN2_GENERATED_DIR   Override generated images directory
    IMGGEN2_LOG_LEVEL       debug|info|warn|error

  Examples:
    heituz serve                       Start server in this terminal
    heituz start                       Start server in the background
    heituz status --runtime --json     Inspect the running server
    heituz serve --dev                 Start with verbose server diagnostics
    heituz gen "a shiba in space"      Generate from CLI
    heituz gen "a shiba in space" -n 4 -d ./out
                                      Generate 4 candidates in one request
    heituz ps --json                    Watch active async generation jobs
    heituz gen "merge" --ref a.png --ref b.png -q high -o out.png
    heituz video "a cat playing piano" --duration 10
    heituz ls -n 10                    Last 10 generations
    heituz capabilities --json         Inspect supported models/options
    heituz models --json               List image/video models by lane
    heituz defaults --json             Inspect running server defaults
    heituz graph validate workflow.json --json  Validate an agent-authored graph
    heituz ping                        Health check
`;
}
