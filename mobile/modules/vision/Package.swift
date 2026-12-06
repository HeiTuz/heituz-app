// swift-tools-version:5.9
// SwiftPM boundary of the iOS detection core: MediaPipe and the Swift pipeline
// live behind one dynamic library product, so MediaPipe's package -all_load
// stops at this product's link and never reaches the app target's own link,
// where it duplicated symbols with React Native Skia's static libraries.

import PackageDescription

let package = Package(
    name: "HeiTuzVision",
    // Declared explicitly: MediaPipe 1.2.3 requires iOS 15+, which is above
    // SwiftPM's default minimum, and the harness app links at iOS 16.4.
    platforms: [
        .iOS(.v16),
    ],
    // Skia's public headers use C++17.
    products: [
        .library(name: "HeiTuzVision", type: .dynamic, targets: ["HeiTuzVision"]),
    ],
    dependencies: [
        // MediaPipe Tasks Vision 1.2.3, pinned to the official revision that the
        // golden checksums were verified against (plan 8.2 D1).
        .package(
            url: "https://github.com/google-ai-edge/mediapipe",
            revision: "07b4da024346f8a86c0496dd077ca1b2e4ab2c32"
        ),
    ],
    targets: [
        .target(
            name: "HeiTuzVision",
            dependencies: [
                .product(name: "MediaPipeTasksVision", package: "mediapipe"),
                "VisionJpeg",
            ],
            path: "ios",
            exclude: [
                // The Nitro bridge stays in the app target; only the Swift
                // pipeline moves into this package.
                "VisionDetector.mm",
            ]
        ),
        // JPEG pixel decode for the detection source (see jpeg/include/VisionJpeg.h).
        // It compiles against the Skia public headers installed with RN Skia
        // (prepare-framework.sh keeps the skia-headers symlink current) and the
        // binary target links RN Skia's Skia static library inside this package's
        // dynamic library, so the app-target link isolation above is untouched;
        // the app still links only the built framework.
        .target(
            name: "VisionJpeg",
            dependencies: ["RNSkiaLibs"],
            path: "jpeg",
            sources: ["jpeg_decode.cpp"],
            cxxSettings: [
                .headerSearchPath("skia-headers"),
            ]
        ),
        .binaryTarget(
            name: "RNSkiaLibs",
            // The same library build the app links through RN Skia, so the
            // detection pixels match the color pass's Skia JPEG RGB.
            path: "../../engine-harness/node_modules/@shopify/react-native-skia/libs/ios/libskia.xcframework"
        ),
    ],
    cxxLanguageStandard: .cxx17
)
