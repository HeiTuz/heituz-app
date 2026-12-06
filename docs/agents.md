# Using HeiTuz from agents

Registering HeiTuz with Codex, Claude Code or Grok CLI, the wrapper the app installs, remote and headless setups, and the workflow commands. Back to the [README](../README.md).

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
