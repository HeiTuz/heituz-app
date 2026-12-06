#!/bin/bash
# Prepare the Android Rust staticlibs consumed by the unified libheituz_native.so CMake build.
#
# Always run through the repository's isolated wrapper:
#   scripts/isolated.sh bash mobile/modules/retouch-bridge/scripts/prepare-staticlib-android.sh
set -euo pipefail

script_dir=$(cd "$(dirname "$0")" && pwd)
bridge_dir=$(cd "$script_dir/.." && pwd)
repo_root=$(cd "$bridge_dir/../../.." && pwd)
crate_dir="$repo_root/native/retouch-core"

resolve_real_home() {
  if command -v dscl >/dev/null 2>&1; then
    dscl . -read "/Users/$(id -un)" NFSHomeDirectory 2>/dev/null | awk '{print $2}' | head -1
  elif command -v getent >/dev/null 2>&1; then
    getent passwd "$(id -un)" 2>/dev/null | cut -d: -f6 | head -1
  else
    printf '%s\n' "${HOME:-}"
  fi
}

real_home=$(resolve_real_home)

if [ -z "${RUSTUP_HOME:-}" ]; then
  rustup_home="$real_home/.rustup"
else
  rustup_home="$RUSTUP_HOME"
fi

if command -v rustup >/dev/null 2>&1; then
  toolchain_bin=$(RUSTUP_HOME="$rustup_home" rustup which cargo | xargs dirname)
  PATH="$toolchain_bin:$PATH"
  export PATH
fi

TARGETS=(
  "aarch64-linux-android:arm64-v8a:aarch64-linux-android24-clang"
  "x86_64-linux-android:x86_64:x86_64-linux-android24-clang"
)

for entry in "${TARGETS[@]}"; do
  rust_target="${entry%%:*}"
  if ! RUSTUP_HOME="$rustup_home" rustup target list --installed 2>/dev/null | grep -qx "$rust_target"; then
    echo "prepare-staticlib-android: rustup target $rust_target is not installed." >&2
    echo "prepare-staticlib-android: install it manually once (outside isolated.sh) and rerun." >&2
    exit 1
  fi
done

resolve_ndk_dir() {
  if [ -n "${ANDROID_NDK_HOME:-}" ] && [ -d "$ANDROID_NDK_HOME" ]; then
    printf '%s\n' "$ANDROID_NDK_HOME"
    return 0
  fi

  local sdk_candidates=()
  if [ -n "${ANDROID_HOME:-}" ]; then sdk_candidates+=("$ANDROID_HOME"); fi
  if [ -n "${ANDROID_SDK_ROOT:-}" ]; then sdk_candidates+=("$ANDROID_SDK_ROOT"); fi
  if [ -n "$real_home" ]; then
    sdk_candidates+=("$real_home/Library/Android/sdk" "$real_home/Android/Sdk")
  fi

  local sdk
  for sdk in "${sdk_candidates[@]}"; do
    if [ -d "$sdk/ndk" ]; then
      local highest
      highest=$(ls -1 "$sdk/ndk" 2>/dev/null | sort -V | tail -n 1 || true)
      if [ -n "$highest" ] && [ -d "$sdk/ndk/$highest" ]; then
        printf '%s\n' "$sdk/ndk/$highest"
        return 0
      fi
      if [ -d "$sdk/ndk/27.1.12297006" ]; then
        printf '%s\n' "$sdk/ndk/27.1.12297006"
        return 0
      fi
    fi
  done

  return 1
}

ndk_dir=$(resolve_ndk_dir || true)
if [ -z "$ndk_dir" ] || [ ! -d "$ndk_dir" ]; then
  echo "prepare-staticlib-android: Android NDK not found (set ANDROID_NDK_HOME or ANDROID_HOME)." >&2
  exit 1
fi

llvm_bin=""
for host_dir in "$ndk_dir/toolchains/llvm/prebuilt"/*; do
  if [ -d "$host_dir/bin" ]; then
    llvm_bin="$host_dir/bin"
    break
  fi
done

if [ -z "$llvm_bin" ] || [ ! -x "$llvm_bin/llvm-ar" ]; then
  echo "prepare-staticlib-android: NDK LLVM toolchain bin directory not found under $ndk_dir." >&2
  exit 1
fi

has_cargo_cache() {
  local dir="$1/registry/cache"
  [ -d "$dir" ] && [ -n "$(find "$dir" -mindepth 1 -maxdepth 2 2>/dev/null | head -n 1)" ]
}

if ! has_cargo_cache "${CARGO_HOME:-$repo_root/output/retouch-cargo}"; then
  git_common_dir=$(git -C "$repo_root" rev-parse --git-common-dir 2>/dev/null || true)
  if [ -n "$git_common_dir" ]; then
    if [[ "$git_common_dir" != /* ]]; then
      git_common_dir="$repo_root/$git_common_dir"
    fi
    common_root=$(cd "$git_common_dir/.." && pwd)
    if has_cargo_cache "$common_root/output/retouch-cargo"; then
      export CARGO_HOME="$common_root/output/retouch-cargo"
    fi
  fi
fi

export CARGO_NET_OFFLINE=true
export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$llvm_bin/aarch64-linux-android24-clang"
export CARGO_TARGET_AARCH64_LINUX_ANDROID_AR="$llvm_bin/llvm-ar"
export CC_aarch64_linux_android="$llvm_bin/aarch64-linux-android24-clang"
export AR_aarch64_linux_android="$llvm_bin/llvm-ar"
export CARGO_TARGET_X86_64_LINUX_ANDROID_LINKER="$llvm_bin/x86_64-linux-android24-clang"
export CARGO_TARGET_X86_64_LINUX_ANDROID_AR="$llvm_bin/llvm-ar"
export CC_x86_64_linux_android="$llvm_bin/x86_64-linux-android24-clang"
export AR_x86_64_linux_android="$llvm_bin/llvm-ar"

mkdir -p "$bridge_dir/include"

for entry in "${TARGETS[@]}"; do
  IFS=':' read -r rust_target android_abi clang_bin <<< "$entry"
  if [ ! -x "$llvm_bin/$clang_bin" ]; then
    echo "prepare-staticlib-android: missing NDK compiler $llvm_bin/$clang_bin" >&2
    exit 1
  fi
  (cd "$crate_dir" && cargo build --release --offline --locked --target "$rust_target")
  lib_src="$crate_dir/target/$rust_target/release/libretouch_core.a"
  lib_dst_dir="$bridge_dir/android/libs/$android_abi"
  mkdir -p "$lib_dst_dir"
  install -m 0644 "$lib_src" "$lib_dst_dir/libretouch_core.a"
done

header_src="$crate_dir/include/heituz_retouch.h"
header_dst="$bridge_dir/include/heituz_retouch.h"
install -m 0644 "$header_src" "$header_dst"

echo "prepare-staticlib-android: staged arm64-v8a and x86_64 libretouch_core.a and heituz_retouch.h"
