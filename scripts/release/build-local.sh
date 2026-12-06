#!/bin/bash
# Local release build, kept apart from the development checkout:
#   scripts/release/build-local.sh [--ref <git ref>] [--working-tree] [--signing local|developer-id] [--distribution product|development] [--feed <dir>] [--install <Applications dir>] [--yes]
# 1. Checks out <ref> (default: main) into a separate release worktree (IMGGEN2_RELEASE_TREE, default
#    ~/projects/heituz-release). The development checkout is never built in place, so electron-builder's
#    native rebuild and the build outputs never touch it.
#    --working-tree copies tracked files from the current checkout over HEAD without creating a commit.
#    Untracked files are excluded; tracked deletions must be committed before using this option.
# 2. Stamps a version <package version>-local.<UTC yyyymmddhhmm> so every local build is newer than the last.
#    Compiled output left in the worktree by an earlier build is removed first (clean-build-output.mjs), so the .js of
#    a source that no longer exists cannot ship.
# 3. Builds the arm64 .app with the Electron already in desktop/node_modules (no Electron download), signs it
#    with IMGGEN2_SIGN_IDENTITY when set (a stable identity is what lets the in-app updater accept the next
#    build) or ad hoc otherwise, then writes HeiTuz-<version>-mac-arm64.zip and latest-mac.yml into the feed
#    directory (default ~/HeiTuz-releases/feed; the development edition always uses ~/HeiTuz-releases/feed-development).
#    --distribution picks the edition (default product): development stamps imggen2.distribution=development and
#    bundles the development UI. Only the product edition can be signed with developer-id.
# 4. With --install, copies the .app into the given Applications folder. Without --yes it only prints what it
#    would replace; it refuses while that installed app is running. The app it replaces is kept only as a zip:
#    its feed zip when there is one, otherwise a zip in ~/HeiTuz-releases/backups.noindex (the last 3 are kept).
#    Never keep a replaced or "before" copy as an .app bundle: Launchpad and Spotlight list every one of them.
# Native modules are rebuilt for Electron inside the release worktree, which needs the network once
# (Electron headers / prebuilt binaries). Developer ID mode submits the signed app to Apple
# for notarization and requires an explicit feed and a notarytool keychain profile.
set -euo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
ref=main
feed="$HOME/HeiTuz-releases/feed"
feed_explicit=0
signing=local
distribution=product
install_requested=0
install_dir=""
yes=0
working_tree=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --ref) ref="$2"; shift 2 ;;
    --working-tree) working_tree=1; shift ;;
    --feed) feed="${2:-}"; feed_explicit=1; shift 2 ;;
    --signing) signing="${2:-}"; shift 2 ;;
    --distribution) distribution="${2:-}"; shift 2 ;;
    --install) install_dir="${2:-}"; install_requested=1; shift 2 ;;
    --yes) yes=1; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
case "$distribution" in
  product|development) ;;
  *) echo "unknown distribution: $distribution" >&2; exit 2 ;;
esac
# A development zip in the product feed would auto-update product installs into the development edition.
if [[ "$distribution" == development && $feed_explicit -eq 1 ]]; then
  echo "--distribution development always writes to ~/HeiTuz-releases/feed-development; --feed is not allowed" >&2; exit 2
fi
if [[ "$distribution" == product && "${feed%/}" == "$HOME/HeiTuz-releases/feed-development" ]]; then
  echo "--distribution product must not write to ~/HeiTuz-releases/feed-development; that feed is for the development edition" >&2; exit 2
fi
if [[ "$distribution" == development ]]; then feed="$HOME/HeiTuz-releases/feed-development"; fi
case "$signing" in
  local) ;;
  developer-id)
    if [[ "$distribution" != product ]]; then
      echo "--signing developer-id builds only the product edition" >&2; exit 2
    fi
    if [[ $feed_explicit -ne 1 || -z "$feed" ]]; then
      echo "--signing developer-id requires an explicit --feed" >&2; exit 2
    fi
    if [[ $install_requested -eq 1 ]]; then
      echo "--signing developer-id does not allow --install" >&2; exit 2
    fi
    if [[ ! "${IMGGEN2_SIGN_IDENTITY:-}" =~ ^[[:xdigit:]]{40}$ ]]; then
      echo "IMGGEN2_SIGN_IDENTITY must be a 40-character certificate hash" >&2; exit 2
    fi
    if [[ ! "${APPLE_TEAM_ID:-}" =~ ^[A-Z0-9]{10}$ || ! "${APPLE_KEYCHAIN_PROFILE:-}" =~ [^[:space:]] ]]; then
      echo "APPLE_TEAM_ID and APPLE_KEYCHAIN_PROFILE are required for Developer ID" >&2; exit 2
    fi
    keychain="${APPLE_KEYCHAIN:-$HOME/Library/Keychains/login.keychain-db}"
    if [[ "$keychain" != /* ]]; then keychain="$PWD/$keychain"; fi
    ;;
  *) echo "unknown signing mode: $signing" >&2; exit 2 ;;
esac
# The data folder is named after the app, so a build of this name opens an empty app until the old folder is moved.
data_new="$HOME/Library/Application Support/HeiTuz"
data_old="$HOME/Library/Application Support/ImgGen2"
if [[ $install_requested -eq 1 && ! -e "$data_new" && -e "$data_old" ]]; then
  echo "데이터 이전이 먼저다: 새 데이터 폴더 '$data_new'가 없고 옛 폴더 '$data_old'만 있다. 지금 설치하면 앱이 빈 상태로 뜬다(로그인·라이브러리가 사라진 것처럼 보인다). 옛 폴더를 새 이름으로 옮긴 뒤 다시 실행한다." >&2; exit 5
fi
check_running_target() (
  local target="$1" pid command_line app_running=0
  local -a mcp_pids=()
  while read -r pid command_line; do
    [[ -n "$pid" ]] || continue
    [[ "$command_line" == *"build-local.sh"* ]] && continue
    if [[ "$command_line" == *"$target/Contents/MacOS/HeiTuz"* ]]; then
      printf 'app main process blocks installation (pid %s): %s\n' "$pid" "$command_line" >&2
      app_running=1
    elif [[ "$command_line" == *"$target/Contents/"* && "$command_line" == *"imggen2.js mcp"* ]]; then
      printf 'installed MCP server process blocks installation (pid %s): %s\n' "$pid" "$command_line" >&2
      mcp_pids+=("$pid")
    fi
  done < <(ps -ww -axo pid=,command=)
  if [[ $app_running -eq 1 ]]; then
    echo "quit the app (pid listed above) before installing; this also closes any in-app updater" >&2
    return 4
  fi
  if [[ ${#mcp_pids[@]} -gt 0 ]]; then
    printf 'stop the installed MCP server process(es) listed above (pids: %s) before installing; nothing was stopped\n' "${mcp_pids[*]}" >&2
    return 4
  fi
)
tree="${IMGGEN2_RELEASE_TREE:-$HOME/projects/heituz-release}"
commit=$(git -C "$repo" rev-parse --verify "$ref^{commit}")

if [[ -n "$install_dir" ]]; then
  target="$install_dir/HeiTuz.app"
  check_running_target "$target" || exit $?
fi

if [[ $working_tree -eq 1 ]]; then
  if [[ "$commit" != "$(git -C "$repo" rev-parse HEAD)" ]]; then
    echo "--working-tree requires --ref HEAD" >&2; exit 2
  fi
  if [[ -n "$(git -C "$repo" diff --name-only --diff-filter=D HEAD)" ]]; then
    echo "--working-tree does not support tracked deletions" >&2; exit 2
  fi
fi

if [[ -d "$tree/.git" || -f "$tree/.git" ]]; then
  if [[ -n "$(git -C "$tree" status --porcelain --untracked-files=no)" ]]; then
    echo "release worktree $tree has local changes; refusing" >&2; exit 3
  fi
  # An untracked source left here (a --working-tree build copies files that are only staged) would be compiled and
  # shipped although no commit has it.
  stray=$(git -C "$tree" ls-files --others --exclude-standard -- server.ts config.ts bin lib routes shared desktop resources assets)
  if [[ -n "$stray" ]]; then
    echo "release worktree $tree has untracked files under packaged paths; refusing:" >&2
    echo "$stray" | head -20 >&2; exit 3
  fi
  git -C "$tree" checkout -q --detach "$commit"
else
  git -C "$repo" worktree add -q --detach "$tree" "$commit"
fi
if [[ $working_tree -eq 1 ]]; then
  git -C "$repo" ls-files -z | rsync -a --from0 --files-from=- "$repo/" "$tree/"
  echo "source: tracked working tree; diff SHA-256 $(git -C "$repo" diff --binary HEAD | shasum -a 256)"
fi
for dir in node_modules ui/node_modules desktop/node_modules; do
  if [[ ! -e "$tree/$dir" ]]; then cp -cR "$repo/$dir" "$tree/$dir"; fi
done

base=$("$repo/scripts/isolated.sh" node -p "require('$tree/package.json').version")
version="$base-local.$(date -u +%Y%m%d%H%M)"
identity="${IMGGEN2_SIGN_IDENTITY:--}"
echo "building $version ($distribution) from $(git -C "$tree" log --oneline -1) (sign: $identity)"

if [[ "$signing" == developer-id ]]; then
  identity=$(printf '%s' "$identity" | tr '[:lower:]' '[:upper:]')
  # This builder selects by hash but passes the resulting certificate name to codesign.
  if ! /usr/bin/security find-identity -v -p codesigning "$keychain" | awk -v hash="$identity" '
    match($0, /"Developer ID Application: [^"]+"/) {
      name = substr($0, RSTART, RLENGTH)
      count[name]++
      if (toupper($2) == hash) selected = name
    }
    END { exit !(selected && count[selected] == 1) }
  '; then
    echo "Select a unique, valid Developer ID Application certificate in APPLE_KEYCHAIN" >&2; exit 2
  fi
  output="$tree.developer-builds.noindex/$version"
  mkdir -p "$(dirname "$output")"
  mkdir "$output"
  output=$(cd "$output" && pwd)
fi

# Output of an earlier build of this worktree must not ship: see clean-build-output.mjs.
"$repo/scripts/isolated.sh" node "$repo/scripts/release/clean-build-output.mjs" "$tree"
# Vite reads ui/.env* files, so the UI edition is passed explicitly rather than left to the tree.
ui_dev=0; [[ "$distribution" == development ]] && ui_dev=1
(cd "$tree/desktop" && ../scripts/isolated.sh env VITE_IMGGEN2_DEV="$ui_dev" npm run prepare:app >/dev/null)
if [[ "$signing" == developer-id ]]; then
  # security(1) associates this login-keychain identity with its private key only
  # in the owning GUI home. Keep the isolated environment, but make that one
  # explicit exception for the native signer; notarization still uses the
  # throwaway HOME and an explicit keychain path.
  (cd "$tree/desktop" && IMGGEN2_ALLOW_NETWORK=1 ../scripts/isolated.sh env \
    HOME="$HOME" CSC_NAME="$identity" CSC_KEYCHAIN="$keychain" CSC_IDENTITY_AUTO_DISCOVERY=true \
    IMGGEN2_SIGNING_MODE=developer-id APPLE_TEAM_ID="$APPLE_TEAM_ID" \
    npx electron-builder --mac dir --arm64 --publish never \
    -c.electronDist=node_modules/electron/dist -c.extraMetadata.version="$version" \
    -c.forceCodeSigning=true -c.directories.output="$output")
  "$repo/scripts/isolated.sh" env APPLE_TEAM_ID="$APPLE_TEAM_ID" \
    APPLE_KEYCHAIN_PROFILE="$APPLE_KEYCHAIN_PROFILE" APPLE_KEYCHAIN="$keychain" \
    node "$repo/scripts/release/run-developer-release.mjs" "$output/mac-arm64/HeiTuz.app" "$feed" "$version" "$output/notary"
  exit 0
fi
rm -rf "$tree/desktop/dist"
(cd "$tree/desktop" && IMGGEN2_ALLOW_NETWORK=1 ../scripts/isolated.sh env CSC_IDENTITY_AUTO_DISCOVERY=false \
  IMGGEN2_BUILD_DISTRIBUTION="$distribution" \
  npx electron-builder --mac dir --arm64 --publish never \
  -c.electronDist=node_modules/electron/dist -c.extraMetadata.version="$version" \
  -c.extraMetadata.imggen2.distribution="$distribution" >/dev/null)
app="$tree/desktop/dist/mac-arm64/HeiTuz.app"
# electron-updater reads this file on download even with setFeedURL; the real feed URL is set at runtime.
printf 'provider: generic\nurl: http://127.0.0.1/\nupdaterCacheDirName: heituz-updater\n' > "$app/Contents/Resources/app-update.yml"
codesign --force --deep --options runtime --timestamp=none \
  --entitlements "$tree/desktop/build/entitlements.mac.plist" -s "$identity" "$app"
codesign --verify --deep --strict "$app"

mkdir -p "$feed"
zip_name="HeiTuz-$version-mac-arm64.zip"
ditto -c -k --sequesterRsrc --keepParent "$app" "$feed/$zip_name"
"$repo/scripts/isolated.sh" node "$repo/scripts/release/write-feed-manifest.mjs" "$feed" "$zip_name" "$version"
echo "feed: $feed/latest-mac.yml -> $zip_name"

if [[ -n "$install_dir" ]]; then
  target="$install_dir/HeiTuz.app"
  check_running_target "$target" || exit $?
  if [[ $yes -ne 1 ]]; then echo "dry run: would install $version to $target (add --yes)"; exit 0; fi
  mkdir -p "$install_dir"
  if [[ -d "$target" ]]; then
    old=$(/usr/libexec/PlistBuddy -c "Print CFBundleShortVersionString" "$target/Contents/Info.plist" 2>/dev/null || echo unknown)
    if [[ ! -f "$feed/HeiTuz-$old-mac-arm64.zip" ]]; then
      # A .noindex folder is skipped by Spotlight, and a zip is not an app Launchpad can list.
      backups="$HOME/HeiTuz-releases/backups.noindex"
      mkdir -p "$backups"
      ditto -c -k --sequesterRsrc --keepParent "$target" "$backups/HeiTuz-$old-mac-arm64.zip"
      ls -1t "$backups"/HeiTuz-*-mac-arm64.zip | tail -n +4 | while IFS= read -r stale; do rm -f "$stale"; done
      echo "kept the replaced $old as $backups/HeiTuz-$old-mac-arm64.zip"
    fi
  fi
  rm -rf "$target"
  ditto "$app" "$target"
  # The feed zip is the build archive; a second .app would appear in Launchpad.
  rm -rf "$app"
  echo "installed $version to $target"
fi
