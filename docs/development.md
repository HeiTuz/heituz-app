# Development

Checks to run before a change, and why every command goes through the isolation wrapper. Back to the [README](../README.md).

## Checks

```sh
scripts/isolated.sh npm run typecheck
scripts/isolated.sh npm run typecheck:tests
scripts/isolated.sh npm run lint
scripts/isolated.sh npm test             # the whole node:test suite
scripts/isolated.sh npm run ui:build
```

The target for the full test suite is zero failures.

## Isolated runs

`scripts/isolated.sh` runs a command with a throwaway HOME and an empty environment (`env -i`), so the development machine's sign-ins, API keys, other apps' data folders and `IMGGEN2_*` overrides cannot leak into tests. Always wrap tests and npm commands with it.
