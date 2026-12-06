# HeiTuz

English · [한국어](README.ko.md)

HeiTuz is an image studio for desktop and mobile. You build image and video workflows on a node canvas, run them against several model providers (Grok Imagine, GPT Image, fal), and keep the results in a local library. Coding agents drive the same engine through a CLI and an MCP server, so Grok CLI, Codex and Claude Code can plan and run workflows on your behalf.

- **Node canvas.** Chain prompts, references and model nodes, then run the whole graph or only the targets you pick.
- **Several providers, one library.** Grok Imagine, GPT Image and fal models sit side by side; results land in one local library.
- **Agents that ask first.** Agents get a dry-run plan, then an explicit approval step and a spend cap before anything is generated.
- **Tested offline.** About 7,900 contract and regression tests run against fake providers, with no network and no spend.

> **Source available, not open source.** The code is published for reference; all rights are reserved (see [LICENSE](LICENSE)). This public snapshot has sign-in and the hosted features switched off (see [About this public snapshot](#about-this-public-snapshot)).

![The workflow canvas: a text prompt feeding Grok Imagine Image 2.0 nodes, with generation options on the right](site/app-workflow.png)

### Made in HeiTuz

Two results from one prompt node, generated with Grok Imagine Image 2.0 on the canvas above.

<p>
  <img src="docs/images/grok-imagine-1.jpg" alt="A clear glass sneaker floating over a rain-soaked Seoul street at night, neon signs reflecting on the asphalt" width="49%">
  <img src="docs/images/grok-imagine-2.jpg" alt="A second take: the glass sneaker under a beam of light on a neon-lit Seoul street in the rain" width="49%">
</p>

## What is in this repository

| Part | Status | Where |
| --- | --- | --- |
| Desktop app | Working. An Electron shell starts a local Express server, which serves a React/Vite UI and a SQLite store | `desktop/`, `server.ts`, `routes/`, `lib/`, `ui/` |
| CLI and MCP server | Working. `heituz` covers sign-in, generation, workflows, the library and presets; `heituz mcp` exposes it to agents | `bin/` |
| Mobile app | In development. On-device portrait editing (face, body, skin, color) with on-device landmark detection | `mobile/`, `native/retouch-core/` (Rust) |
| Cloud service | In development. Accounts, credits and store catalog for the hosted features | `cloud/` |

HeiTuz started as a fork of an MIT-licensed open-source image studio and is now developed as its own product. Sources, the baseline and licence texts are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## How it uses Grok

- **Generation.** Grok Imagine image and video models are first-class nodes on the canvas, next to GPT Image and fal models.
- **Sign-in.** `heituz grok login` signs in with your xAI account through the OAuth device flow, so generation runs on your own Grok subscription.
- **Agents.** `grok mcp add heituz ...` registers HeiTuz with Grok CLI. The app can also register itself through Grok CLI's own `mcp add/remove/list` commands, without writing Grok's config files. A Grok Bot connector uses the same MCP server from a headless Linux box.

## Running it

The public snapshot builds and its tests pass, but sign-in and the hosted features need your own OAuth client IDs and service URLs. Node 22 or later. Run every command through the isolation wrapper ([why](docs/development.md#isolated-runs)).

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

## Using it from agents

Register `heituz mcp` as a stdio MCP server. `<path>` is the absolute path that runs the CLI of the current install.

```sh
claude mcp add heituz -s user -- <path> mcp
codex mcp add heituz -- <path> mcp
grok mcp add heituz -s user -- <path> mcp
```

A run always goes plan first, then approval, then generation:

```sh
heituz graph plan --session <sessionId> --json      # dry run, generates nothing
heituz workflow run --session <sessionId> --graph-version <graphVersion> \
  --target <targets> --request-id <requestId> --plan-hash <planHash> --json
```

`workflow run` starts real generation, so agents call it only after the user approves the plan, and credit-billed steps also need a matching `--spend-cap`. The wrapper the app installs, remote and headless setups, Codex settings, the workflow JSON schema and the full command list are in [docs/agents.md](docs/agents.md).

## About this public snapshot

This repository is a snapshot of a private working repository. Internal planning documents, audit logs and deployment scripts are left out, and a few values are replaced with placeholders: the OAuth client IDs (`REPLACE_WITH_YOUR_..._CLIENT_ID`) and the hosted service URLs (`*.203.0.113.10.sslip.io`, a documentation address). Checks and the isolated test setup are in [docs/development.md](docs/development.md).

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
