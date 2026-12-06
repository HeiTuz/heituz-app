#!/bin/bash
# Prepare the Rust staticlib xcframework (iOS device + simulator) consumed by the HeituzRetouchBridge pod.
#
# Always run this through the repository's isolated wrapper so cargo sees no
# user environment (npm/node/cargo contract for this repository):
#   scripts/isolated.sh bash mobile/modules/retouch-bridge/scripts/prepare-staticlib.sh
#
# The toolchain is resolved at run time; the script never hardcodes an absolute
# rustup toolchain path for a specific user.
set -euo pipefail

RUST_TARGETS=("aarch64-apple-ios-sim" "aarch64-apple-ios")

script_dir=$(cd "$(dirname "$0")" && pwd)
bridge_dir=$(cd "$script_dir/.." && pwd)
repo_root=$(cd "$bridge_dir/../../.." && pwd)
crate_dir="$repo_root/native/retouch-core"

# isolated.sh replaces HOME with a throwaway directory, so rustup cannot find
# its own installation anymore. Look up the real home only to locate the rustup
# storage, then prepend that toolchain's cargo/rustc directory to PATH. The
# toolchain binaries run directly (no shim), so RUSTUP_HOME is never exported
# into the build and cargo uses the repository-local dependency cache from isolated.sh.
if [ -z "${RUSTUP_HOME:-}" ]; then
  real_home=$(dscl . -read "/Users/$(id -un)" NFSHomeDirectory | awk '{print $2}' | head -1)
  rustup_home="$real_home/.rustup"
else
  rustup_home="$RUSTUP_HOME"
fi

if command -v rustup >/dev/null 2>&1; then
  toolchain_bin=$(RUSTUP_HOME="$rustup_home" rustup which cargo | xargs dirname)
  PATH="$toolchain_bin:$PATH"
  export PATH
fi

# The iOS targets are preinstalled toolchain components here; installing them
# would need network access, which the isolated wrapper refuses.
for target in "${RUST_TARGETS[@]}"; do
  if ! RUSTUP_HOME="$rustup_home" rustup target list --installed 2>/dev/null | grep -qx "$target"; then
    echo "prepare-staticlib: rustup target $target is not installed." >&2
    echo "prepare-staticlib: install it manually once (outside isolated.sh) and rerun." >&2
    exit 1
  fi
done

# --offline and --locked keep the build reproducible from the committed lockfile.
# Staging directories are created here because a fresh checkout does not carry
# them (the artifacts are gitignored).
mkdir -p "$bridge_dir/lib" "$bridge_dir/include"
for target in "${RUST_TARGETS[@]}"; do
  (cd "$crate_dir" && cargo build --release --offline --locked --target "$target")
done

header_src="$crate_dir/include/heituz_retouch.h"
header_dst="$bridge_dir/include/heituz_retouch.h"
xcframework="$bridge_dir/lib/HeituzRetouchCore.xcframework"
slice_dir="$bridge_dir/lib/.slices"

# install exits non-zero on failure, which set -e turns into a hard stop.
install -m 0644 "$header_src" "$header_dst"

# Each slice needs the same library file name; stage them apart, then bundle both
# platforms (device and simulator) into one xcframework. The old single-slice
# archive is removed so the pod never links a stale simulator-only library.
rm -rf "$slice_dir" "$xcframework" "$bridge_dir/lib/libheituz_retouch.a"
create_args=()
for target in "${RUST_TARGETS[@]}"; do
  mkdir -p "$slice_dir/$target"
  install -m 0644 "$crate_dir/target/$target/release/libretouch_core.a" "$slice_dir/$target/libheituz_retouch.a"
  create_args+=(-library "$slice_dir/$target/libheituz_retouch.a")
done
xcodebuild -create-xcframework "${create_args[@]}" -output "$xcframework"
rm -rf "$slice_dir"

# Symbol-level verification happens when the Xcode linker actually consumes the
# archive and when the app binary runs; Apple nm cannot read the Rust standard
# library bitcode members, so a local nm pass here is not a reliable gate.
echo "prepare-staticlib: staged $(basename "$xcframework") (${RUST_TARGETS[*]}) and heituz_retouch.h"
