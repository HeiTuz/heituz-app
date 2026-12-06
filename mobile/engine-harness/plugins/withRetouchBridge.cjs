const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const {
  AndroidConfig,
  withAndroidManifest,
  withAppBuildGradle,
  withDangerousMod,
  withGradleProperties,
  withMainActivity,
  withMainApplication,
  withPodfile,
} = require("expo/config-plugins");

const POD_LINE = "  pod 'HeituzRetouchBridge', :path => '../../modules/retouch-bridge'";
const ANCHOR_LINE = "use_expo_modules!";
const POD_MARKER = "pod 'HeituzRetouchBridge'";
const ANDROID_ARCHITECTURES = "arm64-v8a,x86_64";
const ANDROID_BLOCK_BEGIN = "// BEGIN heituz-retouch-bridge";
const ANDROID_BLOCK_END = "// END heituz-retouch-bridge";
const CAMERA_PACKAGE_BLOCK_BEGIN = "// BEGIN heituz-camera-package";
const CAMERA_PACKAGE_BLOCK_END = "// END heituz-camera-package";
const PROGUARD_BLOCK_BEGIN = "# BEGIN heituz-retouch-bridge";
const PROGUARD_BLOCK_END = "# END heituz-retouch-bridge";
const MAIN_APP_ANCHOR = "loadReactNative(this)";
const MAIN_APP_PACKAGE_ANCHOR = "PackageList(this).packages.apply {";
const MAIN_ACTIVITY_ANCHOR = "super.onCreate(null)";
const CAMERAX_VERSION = "1.4.2";
const ANDROID_CAMERAX_DEPENDENCIES = [
  `androidx.camera:camera-core:${CAMERAX_VERSION}`,
  `androidx.camera:camera-camera2:${CAMERAX_VERSION}`,
  `androidx.camera:camera-lifecycle:${CAMERAX_VERSION}`,
  `androidx.camera:camera-view:${CAMERAX_VERSION}`,
];
const ANDROID_STORE_DEPENDENCIES = [
  "com.android.billingclient:billing-ktx:7.1.1",
  "com.google.android.play:integrity:1.4.0",
];
const ANDROID_PERMISSIONS = [
  "android.permission.CAMERA",
  "android.permission.READ_MEDIA_IMAGES",
  "android.permission.READ_MEDIA_VISUAL_USER_SELECTED",
  "com.android.vending.BILLING",
];
const ANDROID_CAMERA_FEATURES = [
  "android.hardware.camera",
  "android.hardware.camera.front",
];
const FILE_PROVIDER_AUTHORITY = "${applicationId}.heituz.fileprovider";
// 원본 사본(files/edits/originals)은 클라우드 백업에서만 뺀다. 기기 간 이전(device-transfer)에는 남는다.
// 규칙 파일은 retouch-bridge res/xml에 있다. 클라우드 백업은 25MB를 넘으면 통째로 안 올라가니 이 제외만으로 백업이 살아난다는 보장은 없다.
const BACKUP_RULES = {
  "android:dataExtractionRules": "@xml/heituz_data_extraction_rules",
  "android:fullBackupContent": "@xml/heituz_full_backup_content",
};
const AUTH_RETURN_SCHEME = "heituz";
const AUTH_RETURN_HOST = "auth-return";

// mobile/engine-harness/plugins -> mobile/engine-harness -> mobile -> repo root
const pluginsDir = __dirname;
const engineHarnessDir = path.resolve(pluginsDir, "..");
const mobileDir = path.resolve(engineHarnessDir, "..");
const repoRoot = path.resolve(mobileDir, "..");
const bridgeScriptsDir = path.join(mobileDir, "modules", "retouch-bridge", "scripts");

// Idempotent Podfile surgery: insert the local pod right after use_expo_modules!
// inside the app target. Prebuild regenerates the Podfile, so this runs on every
// prebuild and must be safe to apply repeatedly.
function applyPodfileContent(content) {
  if (content.includes(POD_MARKER)) {
    return content;
  }
  const lines = content.split("\n");
  const anchorIndex = lines.findIndex((line) => line.trim() === ANCHOR_LINE);
  if (anchorIndex === -1) {
    throw new Error(
      "withRetouchBridge: Podfile has no use_expo_modules! anchor; cannot insert the local pod.",
    );
  }
  lines.splice(anchorIndex + 1, 0, POD_LINE);
  return lines.join("\n");
}

function replaceOrAppendMarkedBlock(content, beginMarker, endMarker, block) {
  const beginIndex = content.indexOf(beginMarker);
  if (beginIndex !== -1) {
    const endIndex = content.indexOf(endMarker, beginIndex);
    if (endIndex === -1) {
      throw new Error(`withRetouchBridge: unterminated marker block ${beginMarker}`);
    }
    return `${content.slice(0, beginIndex)}${block}${content.slice(endIndex + endMarker.length)}`;
  }
  const trimmed = content.trimEnd();
  return trimmed ? `${trimmed}\n\n${block}\n` : `${block}\n`;
}

// Build (or refresh) the simulator staticlib before pod install. Runs through
// the repository's isolated wrapper so cargo sees no user environment.
function withRetouchStaticlib(config) {
  return withDangerousMod(config, [
    "ios",
    (innerConfig) => {
      execFileSync(
        "bash",
        [
          path.join(repoRoot, "scripts", "isolated.sh"),
          path.join(bridgeScriptsDir, "prepare-staticlib.sh"),
        ],
        { cwd: repoRoot, stdio: "inherit" },
      );
      return innerConfig;
    },
  ]);
}

function withAndroidRetouchStaticlib(config) {
  return withDangerousMod(config, [
    "android",
    (innerConfig) => {
      const projectRoot = innerConfig.modRequest?.projectRoot ?? engineHarnessDir;
      const resolvedRepoRoot = path.resolve(projectRoot, "..", "..");
      execFileSync(
        "bash",
        [
          path.join(resolvedRepoRoot, "scripts", "isolated.sh"),
          "bash",
          path.join(
            resolvedRepoRoot,
            "mobile",
            "modules",
            "retouch-bridge",
            "scripts",
            "prepare-staticlib-android.sh",
          ),
        ],
        { cwd: resolvedRepoRoot, stdio: "inherit" },
      );
      return innerConfig;
    },
  ]);
}

function applyAndroidGradleProperties(properties) {
  let updated = false;
  const result = [];
  for (const item of properties) {
    if (item.type === "property" && item.key === "reactNativeArchitectures") {
      if (!updated) {
        result.push({ ...item, value: ANDROID_ARCHITECTURES });
        updated = true;
      }
      continue;
    }
    result.push(item);
  }
  if (!updated) {
    result.push({
      type: "property",
      key: "reactNativeArchitectures",
      value: ANDROID_ARCHITECTURES,
    });
  }
  return result;
}

function applyAndroidAppBuildGradle(content) {
  const extraDeps = [...ANDROID_CAMERAX_DEPENDENCIES, ...ANDROID_STORE_DEPENDENCIES].map(
    (dep) => `    implementation("${dep}")`,
  );
  const block = [
    ANDROID_BLOCK_BEGIN,
    "android {",
    "    defaultConfig {",
    "        externalNativeBuild {",
    "            cmake {",
    '                arguments "-DANDROID_STL=c++_shared", "-DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON"',
    "            }",
    "        }",
    "    }",
    "    externalNativeBuild {",
    "        cmake {",
    '            path = file("../../../modules/retouch-bridge/android/jni/CMakeLists.txt")',
    "        }",
    "    }",
    "    sourceSets {",
    "        main {",
    "            java.srcDirs += [",
    '                file("../../../modules/retouch-bridge/android/src/main/java"),',
    '                file("../../../modules/vision/android/src/main/java"),',
    "            ]",
    "            res.srcDirs += [",
    '                file("../../../modules/retouch-bridge/android/src/main/res"),',
    "            ]",
    "        }",
    "    }",
    "}",
    "",
    "dependencies {",
    ...extraDeps,
    "}",
    ANDROID_BLOCK_END,
  ].join("\n");
  return replaceOrAppendMarkedBlock(content, ANDROID_BLOCK_BEGIN, ANDROID_BLOCK_END, block);
}

function mainApplicationSnippet(indent) {
  return [
    `${indent}${ANDROID_BLOCK_BEGIN}`,
    `${indent}com.margelo.nitro.JNIOnLoad.initializeNativeNitro()`,
    `${indent}com.heituz.photo.HeituzPhotoLibrary.init(this)`,
    `${indent}com.heituz.camera.HeituzCamera.init(this)`,
    `${indent}com.heituz.auth.HeituzCloudAuth.init(this)`,
    `${indent}com.heituz.attest.HeituzDeviceAttest.init(this)`,
    `${indent}com.heituz.billing.HeituzStoreBilling.init(this)`,
    `${indent}com.heituz.vision.HeituzVision.init(this)`,
    `${indent}System.loadLibrary("heituz_native")`,
    `${indent}${ANDROID_BLOCK_END}`,
  ].join("\n");
}

function mainApplicationPackageSnippet(indent) {
  return [
    `${indent}${CAMERA_PACKAGE_BLOCK_BEGIN}`,
    `${indent}add(com.heituz.camera.HeituzCameraPackage())`,
    `${indent}add(com.heituz.video.HeituzVideoPackage())`,
    `${indent}${CAMERA_PACKAGE_BLOCK_END}`,
  ].join("\n");
}

function mainActivitySnippet(indent) {
  return [
    `${indent}${ANDROID_BLOCK_BEGIN}`,
    `${indent}androidx.core.view.WindowCompat.setDecorFitsSystemWindows(window, false)`,
    `${indent}val isDarkMode = (resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) == android.content.res.Configuration.UI_MODE_NIGHT_YES`,
    `${indent}androidx.core.view.WindowInsetsControllerCompat(window, window.decorView).apply {`,
    `${indent}  isAppearanceLightStatusBars = !isDarkMode`,
    `${indent}  isAppearanceLightNavigationBars = !isDarkMode`,
    `${indent}}`,
    `${indent}if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {`,
    `${indent}  window.isStatusBarContrastEnforced = false`,
    `${indent}  window.isNavigationBarContrastEnforced = false`,
    `${indent}}`,
    `${indent}${ANDROID_BLOCK_END}`,
  ].join("\n");
}

function replaceOrInsertIndentedBlock(content, options) {
  const { beginMarker, endMarker, anchor, alreadyPresent, buildSnippet, indentExtra = "", missingAnchorMessage } = options;
  const lines = content.split("\n");
  const beginIndex = lines.findIndex((line) => line.trim() === beginMarker);
  if (beginIndex !== -1) {
    const endIndex = lines.findIndex(
      (line, index) => index > beginIndex && line.trim() === endMarker,
    );
    if (endIndex === -1) {
      throw new Error(`withRetouchBridge: unterminated marker block ${beginMarker}`);
    }
    const indent = lines[beginIndex].match(/^(\s*)/)[1];
    lines.splice(beginIndex, endIndex - beginIndex + 1, ...buildSnippet(indent).split("\n"));
    return lines.join("\n");
  }
  if (alreadyPresent && content.includes(alreadyPresent)) {
    return content;
  }
  const anchorIndex = lines.findIndex((line) => line.trim() === anchor);
  if (anchorIndex === -1) {
    throw new Error(missingAnchorMessage);
  }
  const indent = `${lines[anchorIndex].match(/^(\s*)/)[1]}${indentExtra}`;
  lines.splice(anchorIndex + 1, 0, ...buildSnippet(indent).split("\n"));
  return lines.join("\n");
}

function applyMainApplicationContent(content) {
  const withPackage = replaceOrInsertIndentedBlock(content, {
    beginMarker: CAMERA_PACKAGE_BLOCK_BEGIN,
    endMarker: CAMERA_PACKAGE_BLOCK_END,
    anchor: MAIN_APP_PACKAGE_ANCHOR,
    alreadyPresent: "add(com.heituz.camera.HeituzCameraPackage())",
    buildSnippet: mainApplicationPackageSnippet,
    indentExtra: "  ",
    missingAnchorMessage:
      "withRetouchBridge: MainApplication has no PackageList(this).packages.apply { anchor; cannot register HeituzCameraPackage.",
  });
  return replaceOrInsertIndentedBlock(withPackage, {
    beginMarker: ANDROID_BLOCK_BEGIN,
    endMarker: ANDROID_BLOCK_END,
    anchor: MAIN_APP_ANCHOR,
    alreadyPresent: 'System.loadLibrary("heituz_native")',
    buildSnippet: mainApplicationSnippet,
    missingAnchorMessage:
      "withRetouchBridge: MainApplication has no loadReactNative(this) anchor; cannot insert native init.",
  });
}

function applyMainActivityContent(content) {
  return replaceOrInsertIndentedBlock(content, {
    beginMarker: ANDROID_BLOCK_BEGIN,
    endMarker: ANDROID_BLOCK_END,
    anchor: MAIN_ACTIVITY_ANCHOR,
    alreadyPresent: "WindowCompat.setDecorFitsSystemWindows(window, false)",
    buildSnippet: mainActivitySnippet,
    missingAnchorMessage:
      "withRetouchBridge: MainActivity has no super.onCreate(null) anchor; cannot configure edge-to-edge.",
  });
}

function applyAndroidManifest(manifest) {
  for (const permission of ANDROID_PERMISSIONS) {
    AndroidConfig.Permissions.ensurePermission(manifest, permission);
  }
  const rootManifest = manifest.manifest;
  rootManifest["uses-feature"] = rootManifest["uses-feature"] ?? [];
  for (const featureName of ANDROID_CAMERA_FEATURES) {
    const featureEntry = {
      $: {
        "android:name": featureName,
        "android:required": "false",
      },
    };
    const featureIndex = rootManifest["uses-feature"].findIndex(
      (item) => item.$?.["android:name"] === featureName,
    );
    if (featureIndex === -1) {
      rootManifest["uses-feature"].push(featureEntry);
    } else {
      rootManifest["uses-feature"][featureIndex] = featureEntry;
    }
  }
  const mainApplication = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
  // 이 속성은 덮어쓴다. 같은 속성을 거는 다른 plugin(예: expo-secure-store)을 넣으면 순서에 따라 한쪽 규칙이 사라지니 그때 합쳐야 한다.
  Object.assign(mainApplication.$, BACKUP_RULES);
  mainApplication.provider = mainApplication.provider ?? [];
  const providerEntry = {
    $: {
      "android:name": "androidx.core.content.FileProvider",
      "android:authorities": FILE_PROVIDER_AUTHORITY,
      "android:exported": "false",
      "android:grantUriPermissions": "true",
    },
    "meta-data": [
      {
        $: {
          "android:name": "android.support.FILE_PROVIDER_PATHS",
          "android:resource": "@xml/heituz_file_paths",
        },
      },
    ],
  };
  const existingIndex = mainApplication.provider.findIndex(
    (item) => item.$?.["android:authorities"] === FILE_PROVIDER_AUTHORITY,
  );
  if (existingIndex === -1) {
    mainApplication.provider.push(providerEntry);
  } else {
    mainApplication.provider[existingIndex] = providerEntry;
  }
  const mainActivity = AndroidConfig.Manifest.getMainActivity(manifest);
  if (mainActivity) {
    mainActivity["intent-filter"] = mainActivity["intent-filter"] ?? [];
    const authReturnFilter = {
      action: [{ $: { "android:name": "android.intent.action.VIEW" } }],
      category: [
        { $: { "android:name": "android.intent.category.DEFAULT" } },
        { $: { "android:name": "android.intent.category.BROWSABLE" } },
      ],
      data: [
        {
          $: {
            "android:scheme": AUTH_RETURN_SCHEME,
            "android:host": AUTH_RETURN_HOST,
          },
        },
      ],
    };
    const authReturnIndex = mainActivity["intent-filter"].findIndex((filter) =>
      (filter.data ?? []).some(
        (entry) =>
          entry.$?.["android:scheme"] === AUTH_RETURN_SCHEME &&
          entry.$?.["android:host"] === AUTH_RETURN_HOST,
      ),
    );
    if (authReturnIndex === -1) {
      mainActivity["intent-filter"].push(authReturnFilter);
    } else {
      mainActivity["intent-filter"][authReturnIndex] = authReturnFilter;
    }
  }
  return manifest;
}

function applyAndroidProguardRules(content) {
  const block = [
    PROGUARD_BLOCK_BEGIN,
    "-keep class com.heituz.photo.HeituzPhotoLibrary { *; }",
    "-keep class com.heituz.camera.HeituzCamera { *; }",
    "-keep class com.heituz.camera.HeituzCameraAnalyzer { *; }",
    "-keep class com.heituz.camera.HeituzCameraPackage { *; }",
    "-keep class com.heituz.camera.HeituzCameraViewManager { *; }",
    "-keep class com.heituz.camera.HeituzCameraPreviewView { *; }",
    "-keep class com.heituz.auth.HeituzCloudAuth { *; }",
    "-keep class com.heituz.attest.HeituzDeviceAttest { *; }",
    "-keep class com.heituz.billing.HeituzStoreBilling { *; }",
    "-keep class com.heituz.video.HeituzVideoPackage { *; }",
    "-keep class com.heituz.video.HeituzVideoViewManager { *; }",
    "-keep class com.heituz.video.HeituzVideoView { *; }",
    PROGUARD_BLOCK_END,
  ].join("\n");
  return replaceOrAppendMarkedBlock(content, PROGUARD_BLOCK_BEGIN, PROGUARD_BLOCK_END, block);
}

function withAndroidProguardRules(config) {
  return withDangerousMod(config, [
    "android",
    (innerConfig) => {
      const proguardPath = path.join(
        innerConfig.modRequest.platformProjectRoot,
        "app",
        "proguard-rules.pro",
      );
      const current = fs.existsSync(proguardPath) ? fs.readFileSync(proguardPath, "utf8") : "";
      const updated = applyAndroidProguardRules(current);
      if (updated !== current) {
        fs.writeFileSync(proguardPath, updated, "utf8");
      }
      return innerConfig;
    },
  ]);
}

const withRetouchBridge = (config) => {
  config = withRetouchStaticlib(config);
  config = withPodfile(config, (innerConfig) => {
    innerConfig.modResults.contents = applyPodfileContent(innerConfig.modResults.contents);
    return innerConfig;
  });
  config = withAndroidRetouchStaticlib(config);
  config = withAndroidProguardRules(config);
  config = withGradleProperties(config, (innerConfig) => {
    innerConfig.modResults = applyAndroidGradleProperties(innerConfig.modResults);
    return innerConfig;
  });
  config = withAppBuildGradle(config, (innerConfig) => {
    innerConfig.modResults.contents = applyAndroidAppBuildGradle(innerConfig.modResults.contents);
    return innerConfig;
  });
  config = withMainApplication(config, (innerConfig) => {
    innerConfig.modResults.contents = applyMainApplicationContent(innerConfig.modResults.contents);
    return innerConfig;
  });
  config = withMainActivity(config, (innerConfig) => {
    innerConfig.modResults.contents = applyMainActivityContent(innerConfig.modResults.contents);
    return innerConfig;
  });
  config = withAndroidManifest(config, (innerConfig) => {
    innerConfig.modResults = applyAndroidManifest(innerConfig.modResults);
    return innerConfig;
  });
  return config;
};

// Expo resolves plugin paths to the exported function itself.
module.exports = withRetouchBridge;
withRetouchBridge.applyPodfileContent = applyPodfileContent;
withRetouchBridge.applyAndroidGradleProperties = applyAndroidGradleProperties;
withRetouchBridge.applyAndroidAppBuildGradle = applyAndroidAppBuildGradle;
withRetouchBridge.applyAndroidProguardRules = applyAndroidProguardRules;
withRetouchBridge.applyMainApplicationContent = applyMainApplicationContent;
withRetouchBridge.applyMainActivityContent = applyMainActivityContent;
withRetouchBridge.applyAndroidManifest = applyAndroidManifest;
