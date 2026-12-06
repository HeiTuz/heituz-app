#!/bin/bash
# Make a fresh git worktree ready to run the repository's tests, builds and studio e2e (plan v2 1i, 5.1-13). A new worktree has no
# node_modules and none of the build outputs that tests read (server.js, bin/imggen2.js, ui/dist), so every parallel lane starts here.
#   cd <new worktree> && scripts/ui/bootstrap-worktree.sh [--source <worktree>] [--skip-build] [--check]
#
# 1. node_modules and ui/node_modules are cloned (APFS `cp -c -R`: copy-on-write, instant, no network) from a worktree whose
#    package-lock.json and ui/package-lock.json are byte-identical to this one's. --source names it; otherwise the first worktree
#    in `git worktree list` that qualifies is used. If none qualifies the script stops and says to run
#    `IMGGEN2_ALLOW_NETWORK=1 scripts/isolated.sh npm ci` (and `npm ci` in ui/): it never downloads on its own.
# 2. build:server, build:cli and ui:build run under scripts/isolated.sh (skipped by --skip-build).
# 3. The prerequisites for tests are checked: node_modules, tsx, the three build outputs (scripts/lib/testBuildCheck.mjs), Playwright and
#    a system Chrome for the studio e2e, and that scripts/run-studio-e2e.sh can list its specs.
# --check only does step 3 and changes nothing. Exit 0 = ready, 1 = something is missing (the lines starting with "missing" say what).
# Never pushes, never touches another worktree's files (the source is only read), never touches /Applications.
set -euo pipefail
here=$(git rev-parse --show-toplevel 2>/dev/null) || { echo "not inside a git worktree" >&2; exit 1; }
cd "$here"
source_tree=""
skip_build=0
check_only=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --source) source_tree="$2"; shift 2 ;;
    --skip-build) skip_build=1; shift ;;
    --check) check_only=1; shift ;;
    -h|--help) sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done
[[ -x scripts/isolated.sh ]] || { echo "scripts/isolated.sh not found: run this in a checkout of the repository" >&2; exit 1; }

missing=0
note_missing() { echo "missing: $*" >&2; missing=1; }

same_locks() { cmp -s "$here/package-lock.json" "$1/package-lock.json" && cmp -s "$here/ui/package-lock.json" "$1/ui/package-lock.json"; }

find_source() {
  local candidate
  if [[ -n "$source_tree" ]]; then
    candidate=$(cd "$source_tree" && pwd)
    [[ "$candidate" != "$here" ]] || { echo "--source is this worktree" >&2; return 1; }
    [[ -d "$candidate/node_modules" && -d "$candidate/ui/node_modules" ]] || { echo "$candidate has no node_modules and ui/node_modules" >&2; return 1; }
    same_locks "$candidate" || { echo "$candidate has different package-lock.json files from this worktree; its node_modules would not match" >&2; return 1; }
    echo "$candidate"; return 0
  fi
  while IFS= read -r line; do
    candidate="${line#worktree }"
    [[ "$candidate" == "$here" ]] && continue
    [[ -d "$candidate/node_modules" && -d "$candidate/ui/node_modules" ]] || continue
    same_locks "$candidate" || continue
    echo "$candidate"; return 0
  done < <(git worktree list --porcelain | grep '^worktree ')
  return 1
}

clone_modules() {
  local from="$1" rel
  for rel in node_modules ui/node_modules; do
    if [[ -d "$here/$rel" ]]; then echo "$rel already exists; left alone"; continue; fi
    if cp -c -R "$from/$rel" "$here/$rel" 2>/dev/null; then echo "cloned $rel (copy-on-write)"
    else
      echo "cp -c failed (not APFS or another volume); falling back to a plain copy of $rel" >&2
      rm -rf "$here/$rel"; cp -R "$from/$rel" "$here/$rel"; echo "copied $rel"
    fi
  done
}

if [[ $check_only -eq 0 ]]; then
  if [[ ! -d node_modules || ! -d ui/node_modules ]]; then
    if from=$(find_source); then clone_modules "$from"
    else
      echo "no worktree with identical lockfiles and node_modules found. Give --source <worktree>, or install: IMGGEN2_ALLOW_NETWORK=1 scripts/isolated.sh npm ci && (cd ui && IMGGEN2_ALLOW_NETWORK=1 ../scripts/isolated.sh npm ci)" >&2
      exit 1
    fi
  else
    echo "node_modules and ui/node_modules already exist; left alone"
  fi
  if [[ $skip_build -eq 0 ]]; then
    scripts/isolated.sh npm run build:server
    scripts/isolated.sh npm run build:cli
    scripts/isolated.sh npm run ui:build
  fi
fi

[[ -d node_modules ]] || note_missing "node_modules"
[[ -d ui/node_modules ]] || note_missing "ui/node_modules"
[[ -e node_modules/tsx/package.json ]] || note_missing "node_modules/tsx (the test runner imports it)"
[[ -x ui/node_modules/.bin/playwright ]] || note_missing "ui/node_modules/.bin/playwright (studio e2e)"
[[ -d "/Applications/Google Chrome.app" ]] || echo "warning: no system Chrome at /Applications/Google Chrome.app; the studio e2e config uses channel chrome" >&2
if build_message=$(node -e 'import("./scripts/lib/testBuildCheck.mjs").then((m)=>{const t=m.buildArtifactsMessage(process.cwd());if(t){console.log(t);process.exit(1)}})' 2>&1); then :
else note_missing "build outputs: $(echo "$build_message" | sed -n '2p')"; fi
if ! scripts/run-studio-e2e.sh --list >/dev/null 2>&1; then note_missing "scripts/run-studio-e2e.sh --list fails (studio config unreadable)"; fi

if [[ $missing -eq 1 ]]; then echo "not ready: build with scripts/ui/bootstrap-worktree.sh (no --check) or run the commands named above" >&2; exit 1; fi
echo "ready: tests run with scripts/isolated.sh npm test; studio e2e with scripts/run-studio-e2e.sh --reuse-build --port auto <spec>"
