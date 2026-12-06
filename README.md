# HeiTuz

English · [한국어](README.ko.md)

HeiTuz is an image studio for desktop and mobile. You build image and video workflows on a node canvas, run them against several model providers (Grok Imagine, GPT Image, fal), and keep the results in a local library. Coding agents drive the same engine through a CLI and an MCP server, so Grok CLI, Codex and Claude Code can plan and run workflows on your behalf.

![The workflow canvas: a text prompt feeding Grok Imagine Image 2.0 nodes, with generation options on the right](site/app-workflow.png)

## What is in this repository

| Part | Status | Where |
| --- | --- | --- |
| Desktop app | Working. An Electron shell starts a local Express server, which serves a React/Vite UI and a SQLite store | `desktop/`, `server.ts`, `routes/`, `lib/`, `ui/` |
| CLI and MCP server | Working. `heituz` covers sign-in, generation, workflows, the library and presets; `heituz mcp` exposes it to agents | `bin/` |
| Mobile app | In development. On-device portrait editing (face, body, skin, color) with on-device landmark detection | `mobile/`, `native/retouch-core/` (Rust) |
| Cloud service | In development. Accounts, credits and store catalog for the hosted features | `cloud/` |

HeiTuz started as a fork of an MIT-licensed open-source image studio and is now developed as its own product. Sources, the baseline and licence texts are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The code is published for reference under [LICENSE](LICENSE).

### How it uses Grok

- **Generation.** Grok Imagine image and video models are first-class nodes on the canvas (see the screenshot), next to GPT Image and fal models.
- **Sign-in.** `heituz grok login` signs in with your xAI account through the OAuth device flow, so generation runs on your own Grok subscription.
- **Agents.** `grok mcp add heituz ...` registers HeiTuz with Grok CLI. The app can also register itself through Grok CLI's own `mcp add/remove/list` commands, without writing Grok's config files. A Grok Bot connector uses the same MCP server from a headless Linux box.

### About this public snapshot

This repository is a snapshot of a private working repository. Internal planning documents, audit logs and deployment scripts are left out, and a few values are replaced with placeholders: the OAuth client IDs (`REPLACE_WITH_YOUR_..._CLIENT_ID`) and the hosted service URLs (`*.203.0.113.10.sslip.io`, a documentation address). The app builds and its tests pass, but sign-in and the hosted features need your own values.

## Running it

Node 22 or later. Run every command through the isolation wrapper (see "Isolated runs" below).

```sh
scripts/isolated.sh npm ci
scripts/isolated.sh npm run ui:install
scripts/isolated.sh npm run ui:build
scripts/isolated.sh npm start            # server + web UI, default port 47333
```

Desktop app (development run):

```sh
cd desktop && npm ci && npm run prepare:app && npm start
```

The CLI is called `heituz` (`bin/imggen2.ts`, built to `bin/imggen2.js`).

## Using it from agents (Codex, Claude Code, Grok CLI)

Register `heituz mcp` with your agent as a stdio MCP server. `<path>` is the absolute path that runs the CLI of the current install. On a headless Linux box, a fixed wrapper (for example `~/bin/heituz`) `exec`s that install's Node with `bin/imggen2.js`; the Grok Bot connector uses the same wrapper as its command with `["mcp"]` as args. The wrapper must pass arguments and the exit code through unchanged and print nothing but MCP messages on stdout.

```sh
claude mcp add heituz -s user -- <path> mcp
codex mcp add heituz -- <path> mcp
grok mcp add heituz -s user -- <path> mcp
```

The app's "connect an agent" API finds the installed Grok CLI on the same search path and registers, removes and lists HeiTuz with Grok's official `add`/`remove`/`list` commands; it never writes Grok's settings file. The registered command is `bin/heituz` in the HeiTuz config folder (macOS: `~/Library/Application Support/HeiTuz/bin/heituz`, Linux: `~/.heituz/bin/heituz`). This owner-only wrapper keeps the bundled CLI and Electron runtime of the current install, so updating the app in place keeps the registration valid; if you move the app, connect again to refresh the wrapper. Only `IMGGEN2_CONFIG_DIR`, `IMGGEN2_SERVER` and `IMGGEN2_LAN_TOKEN` are kept in the wrapper, and because it can hold a token its permissions are 700. Check the registration with `grok mcp list` and remove it with `grok mcp remove heituz -s user`. `heituz doctor --json` reports whether Grok CLI is installed and where the local registration points.

To register a source checkout without the wrapper, put `/absolute/path/to/node /absolute/path/to/heituz-app/bin/imggen2.js` in place of `<path>`. If you use the macOS Electron binary, also set `ELECTRON_RUN_AS_NODE=1` in the MCP environment. For Codex, after registering, add this to the existing section of `~/.codex/config.toml` (or `$CODEX_HOME/config.toml`):

```toml
[mcp_servers.heituz]
tool_timeout_sec = 600
```

Keep the existing command and args. A Linux wrapper that talks to a remote server passes `IMGGEN2_SERVER` and, if needed, `IMGGEN2_LAN_TOKEN` from its process environment, for example `grok mcp add heituz -s user -- ~/bin/heituz mcp`. Paths and server URLs are relative to the machine running the agent, and the server's file paths may differ from the agent's. A bot that can neither read the server's files nor fetch a URL can use the base64 mode of MCP original-result delivery to rebuild the received bytes as a local file with its MIME type and file name. The downscaled JPEG preview does not stand in for the original PNG, its alpha channel or its full resolution.

Start with `heituz status --json`, `heituz models --json` and `heituz defaults --json` to check sign-in, the supported models and the defaults. `setup` refuses non-interactive agents with exit code 2. The user signs in with `heituz login` (`--device` when headless) or `heituz grok login`, and `heituz open` opens the settings UI.

Here is a `workflow.json` that connects a prompt to an image node. The logical schema is `imggen2.workflow/1`; canvas coordinates live under `ui`. `heituz graph catalog --json` lists the available node types, ports and parameters.

```json
{
  "schema": "imggen2.workflow/1",
  "nodes": [
    {
      "id": "prompt", "type": "text.input", "typeVersion": 1,
      "params": { "prompt": "Product photo of a blue ceramic cup on a white background" },
      "ui": { "x": 0, "y": 0 }
    },
    {
      "id": "image", "type": "image.generate", "typeVersion": 1,
      "params": { "n": 1 },
      "ui": { "x": 360, "y": 0 }
    }
  ],
  "edges": [
    { "from": { "node": "prompt", "port": "text" },
      "to": { "node": "image", "port": "prompt" }, "index": 0 }
  ],
  "exposed": []
}
```

```sh
heituz graph validate workflow.json --json
heituz graph save workflow.json --title "Cup product photo" --json
# Use the sessionId that save returns.
heituz graph plan --session <sessionId> --json
# Pass plan's sessionId, graphVersion, targets (comma-separated), requestId and planHash through unchanged.
heituz workflow run --session <sessionId> --graph-version <graphVersion> \
  --target <targets> --request-id <requestId> --plan-hash <planHash> --json
heituz workflow status <requestId> --json
```

`validate` works offline; `save` and `plan` need a running app server. `plan` is a dry run and generates nothing. `workflow run` starts real generation, so call it only after the user approves the run. Credit-billed steps also need a `--spend-cap <n>` that matches the plan. Grok video runs step by step with `workflow video`; fal video supports building and saving the graph only.

Use `assets list|folders|tags` for the library and `presets list` for presets. Every command has `--help`; put a prompt that looks like an option after `--`, as in `heituz gen -- --version`.

## Checks

```sh
scripts/isolated.sh npm run typecheck
scripts/isolated.sh npm run typecheck:tests
scripts/isolated.sh npm run lint
scripts/isolated.sh npm test             # the whole node:test suite
scripts/isolated.sh npm run ui:build
```

The target for the full test suite is zero failures.

### Isolated runs

`scripts/isolated.sh` runs a command with a throwaway HOME and an empty environment (`env -i`), so the development machine's sign-ins, API keys, other apps' data folders and `IMGGEN2_*` overrides cannot leak into tests. Always wrap tests and npm commands with it.

## Layout

| Path | Contents |
| --- | --- |
| `server.ts`, `config.ts`, `routes/`, `lib/` | Local Express server, configuration, API routes, domain logic |
| `bin/` | CLI (`heituz`) and MCP server |
| `ui/` | React/Vite UI (Zustand) |
| `desktop/` | Electron shell and electron-builder configuration |
| `mobile/` | Mobile app (in development) |
| `native/retouch-core/` | Rust retouching core |
| `cloud/` | Hosted service (in development) |
| `tests/` | node:test contract and regression tests (`ui/e2e` is Playwright) |
| `skill/` | HeiTuz skill for agents. It is a separately published subtree; leave it alone when working in this repository |

## Data locations and port

- Settings and database: `~/Library/Application Support/HeiTuz` on macOS, `~/.heituz` elsewhere. The image library is `~/Documents/HeiTuz/Library`.
- The server's default port is 47333. `/api/health` identifies itself with `app: "imggen2"`, and the desktop app and CLI refuse to attach to a server without that marker.
- Only `IMGGEN2_*` environment variables and `x-imggen2-*` request headers are read. Older names are not.
- Automatic updates are off. No update check or download happens until HeiTuz has its own release channel.

## Cost boundaries

The default development loop costs nothing: tests use fixtures and fake providers only. Real generation (subscription usage, KIE credits, API billing), sign-in and outside network calls happen only when the user asks, and each request states its scope and spending cap first.
