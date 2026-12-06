"""Reuse installed HeiTuz helper; never open auth or make HTTP requests here."""
import json
from pathlib import Path
import sys

skill_scripts, cli, output, receipt = sys.argv[1:5]
sys.path.insert(0, skill_scripts)
import codex_subscription_transport as transport

original_build = transport.build_command


def native_command(*args, **kwargs):
    command = original_build(*args, **kwargs)
    index = command.index("--")
    command[index:index] = [
        "--config", 'model_provider="openai"',
        "--config", 'forced_login_method="chatgpt"',
    ]
    command[-1] += "\nMake at most one image_generation tool call. If it fails, stop without retrying or changing provider."
    return command


transport.build_command = native_command
try:
    prompt = json.load(sys.stdin)["prompt"]
    result = transport.run(prompt, Path(output), [], "--dry-run" not in sys.argv, Path(cli))
    result["retry_policy"] = {"app_automatic_resubmission": False, "sdk_retries_disabled": False,
                              "sdk_retry_control": "not_exposed_for_builtin_openai"}
    Path(receipt).write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
except transport.TransportError as exc:
    Path(receipt).write_text(json.dumps({"transport_state": "failed", "error": str(exc)}), encoding="utf-8")
    sys.exit(1)
