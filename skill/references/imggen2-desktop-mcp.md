# HeiTuz Desktop App Route (MCP)

## Activation

This route is opt-in. Select it only when the user's current request asks to use the HeiTuz desktop app, its saved workflows, or the `heituz_*` MCP tools, or when those tools are already the surface the user named. A bare image request, an exact-count request, or the mere presence of the tools stays on the default Codex subscription route. The app route never replaces a failed Codex or Grok run silently.

The tools talk to the user's own running HeiTuz app (`heituz mcp` is a stdio server that calls the app's local server). Generation uses the accounts the user connected in the app, or the credits the plan shows. It never reads or forwards credentials.

## Source of truth

This document does not list tools or node rules; the running app does, and it changes faster than this skill.

- `heituz_status` returns `mcp.contract` and `mcp.tools`: the tools this app version actually has. Use only those.
- `heituz_node_catalog` returns the node types with a `summary` each, the graph `rules`, `examples`, and which lanes bill credits. Read it before writing a graph.
- Each tool's own description and the server instructions carry the argument details.

In the app, Settings > Connect external AI tools registers `heituz mcp` with Claude Code or Codex. Already-running agent sessions must restart to see the tools. Researching or documenting this route does not authorize a paid or subscription test.

A registration made before the rename is named `imggen2` and points at a folder that no longer exists, and the app does not remove it. If `heituz_*` tools are missing in a new session, remove the old entry (`claude mcp remove --scope user imggen2`, `codex mcp remove imggen2`, `grok mcp remove imggen2 -s user`), connect again from the app, and start a new session. `claude mcp get heituz` shows the new entry, and `heituz_status` answers with the contract number once the tools are there.

## Tool order by job

1. **One image or edit.** `heituz_generate` (with its async option for long requests) or `heituz_edit`, then `heituz_run_status` with the `requestId` and `wait` (seconds) instead of polling in a loop.
2. **Saved template.** `heituz_workflows` (read `runnable`, `targets`, `videoOnly`, `editNodes`) -> `heituz_workflow_plan` -> check the plan -> `heituz_workflow_run` with the plan's `sessionId`, `graphVersion`, `targets`, `requestId`, `planHash` unchanged -> `heituz_run_status`.
3. **New graph.** `heituz_node_catalog` -> `heituz_graph_validate` -> `heituz_graph_save` -> `heituz_graph_plan` -> `heituz_workflow_run` -> `heituz_run_status`.
4. **Video.** A one-off clip is `heituz_video_generate`. A video node of a workflow runs through `heituz_workflow_video` after its image run finished (`runId` = that run's `requestId`). A text-to-video template answers `videoOnly: true`: skip `heituz_workflow_run` and call `heituz_workflow_video` without `runId`.

Before running a plan, check that `accounts[].ready` is true, that references were delivered to every image step, and that the estimate matches the request. Paths are absolute.

## Reference photos

Attach the user's photo to the template's reference node through `edits` on `heituz_workflow_plan`, for example `{node: "kind:reference", set: {images: ["/abs/photo.png"]}}`; other nodes are addressed the same way (`kind:generator` for size and count).
Seed templates for a reference photo and eight 3:4 results:

- `seed-reference-grok-batch`: Grok image 2.0, 2K. Subscription lane.
- `seed-reference-gpt-batch`: ChatGPT (GPT image). Subscription lane.
- `seed-reference-seedream-batch`: Seedream 5.5 through fal. Credit lane.

`prompt` goes to the one prompt node that feeds the final image nodes. If several qualify the plan is refused with candidates; set the prompts through `edits`.

## Worn-look styling template

`seed-fashion-styling` makes four 3:4 images of a model wearing the user's garments (Seedream 5.5, credit lane: plan first, then ask the user for a `spendCap`). It needs MCP contract 15 or later (`heituz_status` `mcp.contract`). Its `kind:styling` node holds the photos and options and composes its own prompt from them, so never set that prompt by hand. Edit it through `edits` on `heituz_workflow_plan`:

- `set.slots`: slot name -> 1 to 6 absolute photo paths (the files are put into the library); `null` or `[]` empties the slot. Slots: `person` (required), `outer`, `top`, `bottom`, `dress`, `shoes`, `bag`, `backdrop`. At least one of `outer`, `top`, `bottom` or `dress`; a dress takes no top or bottom; 10 photos in all, none twice. A plan the rules would refuse is refused before any photo is imported.
- `set.styling`: option key -> value, for example `{"outer.fit":"over"}`; `""` means unspecified. `editNodes` of `heituz_workflows` lists every key and its values under `current.options`; a wrong key or value is refused with the valid ones. Options the app marks as experimental can vary from run to run.
- Image count and size are edited on the generator (`kind:generator`), not on the styling node. Without a `shoes` photo the template puts default shoes on the model.

Example: `[{"node":"kind:styling","set":{"slots":{"person":["/abs/model.png"],"top":["/abs/top.png"]},"styling":{"top.fit":"over"}}},{"node":"kind:generator","set":{"n":2}}]`

Compare each result with the original garment photos (logo, buttons, seams) before delivering it.

## Choosing a lane

The default is a subscription lane: `oauth` (ChatGPT) or `grok`. Use a credit lane such as fal only when the model or feature is not available on a subscription lane, or the user named it. `heituz_models` shows each lane's `status`; use only `ready` lanes, and do not switch lanes on your own after a failure.

Credit lane procedure:

1. Plan first (`heituz_workflow_plan` or `heituz_graph_plan`) and read the estimate and `spendCapRequired`.
2. Tell the user the figure and ask for their limit. Pass a `spendCap` within what the user gave. Never choose the number yourself.
3. Run. A model whose price is provisional can be refused with `SPEND_ESTIMATE_UNAVAILABLE`; report it and let the user decide, do not raise the cap to get past it.

The user's explicit generation request authorizes the bounded run the plan shows. Ask first when a call would exceed it or when the plan shows a credit lane the user did not name.

## When it fails

Branch on `structuredContent.code` and `retry`, not on the message text.

- `retry` says the outcome is uncertain (in-doubt): the provider may already have the request. Check `heituz_run_status` before sending anything again. Resending as new or superseding an earlier attempt bills again, so both need the user's approval.
- `ACCOUNT_OFFLINE`, `GROK_AUTH_REQUIRED`, `accounts[].ready: false`: an account needs login in the app. Ask the user to connect it; do not try another lane.
- `PLAN_CHANGED`: the plan is stale. Run `heituz_workflow_plan` (or `heituz_graph_plan`) again and use the new values.
- `INVALID_PROMPT`, `WORKFLOW_PROMPT_UNCLEAR`, `WORKFLOW_TARGET_UNCLEAR`, `WORKFLOW_REFERENCE_NOT_CONNECTED`, `WORKFLOW_REFERENCE_EMPTY`: the plan is refused before anything is sent. Fix the edit named in the message.
- A call that outlives its wait is still running: follow its `requestId` with `heituz_run_status` or `heituz_jobs`. Do not start a second one.

## Delivery

The files are in the app library and at the absolute paths `heituz_run_status` returns. Apply the normal visual review before claiming completion, and deliver the actual files; a request id, a run state, or a path alone is not delivery evidence. Keep `observed_model` and `model_identity_attested` unset without returned evidence.
