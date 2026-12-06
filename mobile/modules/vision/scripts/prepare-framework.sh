#!/bin/bash
# Builds this SwiftPM package (mobile/modules/vision) as a standalone simulator
# framework with xcodebuild, so MediaPipe's package -all_load stays inside this
# product's link and the app links only the built framework (see
# engine-harness/plugins/withMediaPipeVision.cjs). Usage:
#
#   prepare-framework.sh <frameworks-dir> <resources-dir> [config]
#
# The derived data and package caches live under .build-framework/ so repeated
# prebuilds are incremental and MediaPipe is downloaded once.
set -euo pipefail

frameworks_dir="$1"
resources_dir="$2"
config="${3:-Debug}"
pkg="$(cd "$(dirname "$0")/.." && pwd)"
build_root="$pkg/.build-framework"

cd "$pkg"

# The JPEG decoder compiles against the Skia public headers installed with RN
# Skia (no vendored copies). Expose the package's header tree through a fixed
# symlink so Package.swift can reference it inside the package boundary.
skia_headers="$(cd "$pkg/../.." && pwd)/engine-harness/node_modules/@shopify/react-native-skia/cpp/skia"
skia_library="$pkg/../../engine-harness/node_modules/@shopify/react-native-skia/libs/ios/libskia.xcframework"
if [ ! -d "$skia_library" ]; then
  echo "prepare-framework: missing Skia library: $skia_library" >&2
  exit 1
fi
if [ ! -d "$skia_headers" ]; then
  echo "prepare-framework: @shopify/react-native-skia headers are missing: $skia_headers" >&2
  exit 1
fi
ln -sfn "$skia_headers" "$pkg/jpeg/skia-headers"

xcodebuild -scheme HeiTuzVision -configuration "$config" \
  -destination 'generic/platform=iOS Simulator' \
  ARCHS=arm64 ONLY_ACTIVE_ARCH=YES \
  CODE_SIGNING_ALLOWED=NO \
  -derivedDataPath "$build_root/derived-data" \
  -clonedSourcePackagesDirPath "$build_root/source-packages" \
  build

xcodebuild -scheme HeiTuzVision -configuration "$config" \
  -destination 'generic/platform=iOS' \
  ARCHS=arm64 ONLY_ACTIVE_ARCH=YES \
  CODE_SIGNING_ALLOWED=NO \
  -derivedDataPath "$build_root/derived-data" \
  -clonedSourcePackagesDirPath "$build_root/source-packages" \
  build

sim_products="$build_root/derived-data/Build/Products/$config-iphonesimulator"
dev_products="$build_root/derived-data/Build/Products/$config-iphoneos"
sim_framework="$sim_products/PackageFrameworks/HeiTuzVision.framework"
dev_framework="$dev_products/PackageFrameworks/HeiTuzVision.framework"
if [ ! -d "$sim_framework" ]; then
  echo "prepare-framework: built simulator framework is missing: $sim_framework" >&2
  exit 1
fi
if [ ! -d "$dev_framework" ]; then
  echo "prepare-framework: built device framework is missing: $dev_framework" >&2
  exit 1
fi
rm -rf "$frameworks_dir/HeiTuzVision.framework" "$frameworks_dir/HeiTuzVision.xcframework"
xcodebuild -create-xcframework \
  -framework "$sim_framework" \
  -framework "$dev_framework" \
  -output "$frameworks_dir/HeiTuzVision.xcframework"

# MediaPipe's package resource bundle (MediaPipeTasks_MediaPipeTasksCommon,
# currently the PrivacyInfo.xcprivacy) is built next to the products; Xcode's
# SwiftPM integration would copy it into the app itself, so do that here.
shopt -s nullglob
for bundle in "$sim_products"/*.bundle; do
  rsync -a --delete "$bundle/" "$resources_dir/$(basename "$bundle")/"
done
