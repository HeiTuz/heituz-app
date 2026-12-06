const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const {
  withAppBuildGradle,
  withDangerousMod,
  withXcodeProject,
} = require("expo/config-plugins");

// MediaPipe and the Swift pipeline are built into one standalone framework by
// the local SwiftPM package at ../../modules/vision (see its Package.swift for
// the pinned MediaPipe revision and scripts/prepare-framework.sh for the
// xcodebuild step). A SwiftPM product linked from the app target would still
// pull MediaPipe's package -all_load into the app link (transitive SwiftPM
// dependencies apply their linkerSettings to the consumer), so the app target
// links and embeds only the built framework. It compiles just the Nitro bridge
// (VisionDetector.mm) and bundles the model resources and MediaPipe's resource
// bundle.
const VISION_FRAMEWORK_RELATIVE_DIR = "Frameworks";
const VISION_FRAMEWORK_NAME = "HeiTuzVision";
const VISION_RESOURCES_RELATIVE_DIR = "Resources";
const DETECTOR_SOURCE_FILE = "VisionDetector.mm";
const DETECTOR_SOURCE_FILE_TYPE = "sourcecode.cpp.objcpp";
const MODEL_BASENAMES = [
  "face_landmarker.task",
  "pose_landmarker_full.task",
  "selfie_multiclass_256x256.tflite",
];
// plugins -> engine-harness -> mobile -> repo root; the Xcode project is in engine-harness/ios.
const engineHarnessDir = path.resolve(__dirname, "..");
const mobileDir = path.resolve(engineHarnessDir, "..");
const repoRoot = path.resolve(mobileDir, "..");
const visionSourcesDir = path.join(mobileDir, "modules", "vision", "ios");
const visionModelsDir = path.join(repoRoot, "ui", "public", "retouch", "models");
const visionPackageDir = path.join(mobileDir, "modules", "vision");
const visionPrepareScript = path.join(visionPackageDir, "scripts", "prepare-framework.sh");

function unquote(value) {
  return typeof value === "string" ? value.replace(/^"(.*)"$/, "$1") : value;
}

function relativeToProjectDir(absolutePath) {
  return path
    .relative(path.join(engineHarnessDir, "ios"), absolutePath)
    .split(path.sep)
    .join("/");
}

function ensureDetectorSourceFile() {
  if (!fs.existsSync(path.join(visionSourcesDir, DETECTOR_SOURCE_FILE))) {
    throw new Error(
      `withMediaPipeVision: detector source is missing: ${path.join(visionSourcesDir, DETECTOR_SOURCE_FILE)}`,
    );
  }
}

// Runs the standalone framework build during prebuild, before the pbxproj is
// written: the script builds the SwiftPM package with xcodebuild and copies
// the framework plus MediaPipe's resource bundle into the ios directory that
// this plugin is about to reference.
function runPrepareScript(config) {
  const iosDir = path.join(engineHarnessDir, "ios");
  fs.mkdirSync(path.join(iosDir, VISION_FRAMEWORK_RELATIVE_DIR), { recursive: true });
  fs.mkdirSync(path.join(iosDir, VISION_RESOURCES_RELATIVE_DIR), { recursive: true });
  execFileSync(
    "bash",
    [
      visionPrepareScript,
      path.join(iosDir, VISION_FRAMEWORK_RELATIVE_DIR),
      path.join(iosDir, VISION_RESOURCES_RELATIVE_DIR),
      "Debug",
    ],
    { cwd: repoRoot, stdio: "inherit" },
  );
  return config;
}

function resolveModelBasenames() {
  for (const basename of MODEL_BASENAMES) {
    if (!fs.existsSync(path.join(visionModelsDir, basename))) {
      throw new Error(
        `withMediaPipeVision: model file is missing: ${path.join(visionModelsDir, basename)}`,
      );
    }
  }
  return MODEL_BASENAMES;
}

function sectionKeys(section) {
  return Object.keys(section).filter((key) => !key.endsWith("_comment"));
}

function singleProjectObject(project) {
  const section = project.pbxProjectSection();
  const keys = sectionKeys(section);
  if (keys.length !== 1) {
    throw new Error(
      `withMediaPipeVision: expected exactly one PBXProject object, found ${keys.length}`,
    );
  }
  return section[keys[0]];
}

// The parser keeps string values quoted, so compare through unquote().
function findApplicationTargetUuid(project) {
  const section = project.pbxNativeTargetSection();
  const uuids = sectionKeys(section).filter(
    (key) => unquote(section[key].productType) === "com.apple.product-type.application",
  );
  if (uuids.length !== 1) {
    throw new Error(
      `withMediaPipeVision: expected exactly one application target, found ${uuids.length}`,
    );
  }
  return uuids[0];
}

// Reuse a group with the same name and path, or create one under the main group.
function ensureGroup(project, name, relativeDir) {
  const section = project.hash.project.objects.PBXGroup;
  const find = () =>
    sectionKeys(section).find(
      (key) => unquote(section[key].name) === name && unquote(section[key].path) === relativeDir,
    );
  let groupUuid = find();
  if (!groupUuid) {
    project.addPbxGroup([], name, relativeDir);
    groupUuid = find();
    const mainGroup = section[unquote(singleProjectObject(project).mainGroup)];
    if (!mainGroup.children.some((child) => child.value === groupUuid)) {
      mainGroup.children.push({ value: groupUuid, comment: name });
    }
  }
  return groupUuid;
}

// pbxFile leaves literal "undefined" members and unknown file types behind, and
// labels non-Swift sources "in Resources"; normalize each touched reference.
function normalizeAddedFile(project, filePath, phaseLabel) {
  const fileRefSection = project.pbxFileReferenceSection();
  const refUuid = sectionKeys(fileRefSection).find(
    (key) => unquote(fileRefSection[key].path) === filePath,
  );
  if (!refUuid) {
    return;
  }
  const ref = fileRefSection[refUuid];
  for (const key of Object.keys(ref)) {
    if (ref[key] === undefined || ref[key] === "undefined" || ref[key] === "unknown") {
      delete ref[key];
    }
  }
  if (phaseLabel) {
    const buildFileSection = project.hash.project.objects.PBXBuildFile;
    for (const key of sectionKeys(buildFileSection)) {
      if (buildFileSection[key].fileRef === refUuid) {
        buildFileSection[`${key}_comment`] = `${path.basename(filePath)} in ${phaseLabel}`;
      }
    }
    for (const phaseIsa of ["PBXSourcesBuildPhase", "PBXResourcesBuildPhase", "PBXFrameworksBuildPhase"]) {
      const phaseSection = project.hash.project.objects[phaseIsa];
      if (!phaseSection) {
        continue;
      }
      for (const phaseKey of sectionKeys(phaseSection)) {
        for (const entry of phaseSection[phaseKey].files || []) {
          const buildEntry = buildFileSection[entry.value || entry];
          if (buildEntry && buildEntry.fileRef === refUuid) {
            entry.comment = `${path.basename(filePath)} in ${phaseLabel}`;
          }
        }
      }
    }
  }
}

function applyMediaPipeVision(project) {
  const targetUuid = findApplicationTargetUuid(project);
  const targetName = unquote(project.pbxNativeTargetSection()[targetUuid].name);
  project.updateBuildProperty("USER_HEADER_SEARCH_PATHS", [
    '"$(inherited)"',
    '"$(PODS_ROOT)/Headers/Private/NitroModules"',
    '"$(PODS_ROOT)/Headers/Public/NitroModules"',
  ], undefined, targetName);

  ensureDetectorSourceFile();
  const visionGroupUuid = ensureGroup(project, "VisionModule", relativeToProjectDir(visionSourcesDir));
  project.addSourceFile(
    DETECTOR_SOURCE_FILE,
    { target: targetUuid, lastKnownFileType: DETECTOR_SOURCE_FILE_TYPE },
    visionGroupUuid,
  );
  normalizeAddedFile(project, DETECTOR_SOURCE_FILE, "Sources");

  const modelsGroupUuid = ensureGroup(project, "VisionModels", relativeToProjectDir(visionModelsDir));
  for (const basename of resolveModelBasenames()) {
    project.addResourceFile(basename, { target: targetUuid }, modelsGroupUuid);
    normalizeAddedFile(project, basename, "Resources");
  }

  // Link and embed the standalone framework (addFramework creates the "Embed
  // Frameworks" CopyFiles phase with CodeSignOnCopy). The framework was built
  // by runPrepareScript; a missing build product here is a plugin error, not a
  // silent gap.
  const frameworkRelativePath = `${VISION_FRAMEWORK_RELATIVE_DIR}/${VISION_FRAMEWORK_NAME}.xcframework`;
  if (!fs.existsSync(path.join(engineHarnessDir, "ios", frameworkRelativePath))) {
    throw new Error(
      `withMediaPipeVision: built framework is missing: ${frameworkRelativePath}`,
    );
  }
  // addFramework only appends to an existing "Embed Frameworks" phase, so make
  // sure the phase exists first (prebuild's template project has none).
  if (!project.pbxEmbedFrameworksBuildPhaseObj(targetUuid)) {
    project.addBuildPhase([], "PBXCopyFilesBuildPhase", "Embed Frameworks", targetUuid, "frameworks");
  }
  project.addFramework(frameworkRelativePath, {
    customFramework: true,
    embed: true,
    sign: true,
    target: targetUuid,
  });
  // addFramework leaves literal undefined members behind; clean them like the
  // other added file references and ensure xcframework file type is explicit.
  normalizeAddedFile(project, frameworkRelativePath);
  const fileRefSection = project.pbxFileReferenceSection();
  const fwRefUuid = sectionKeys(fileRefSection).find(
    (key) => unquote(fileRefSection[key].path) === frameworkRelativePath,
  );
  if (fwRefUuid) {
    fileRefSection[fwRefUuid].lastKnownFileType = "wrapper.xcframework";
  }

  // MediaPipe's resource bundle was copied next to the framework by the
  // prepare script; reference it as a plain bundle so the Resources phase
  // copies it into the app (same coverage Xcode's SwiftPM integration had).
  const resourcesGroupUuid = ensureGroup(
    project,
    "VisionResources",
    VISION_RESOURCES_RELATIVE_DIR,
  );
  for (const bundle of fs.readdirSync(
    path.join(engineHarnessDir, "ios", VISION_RESOURCES_RELATIVE_DIR),
  ).sort((a, b) => a.localeCompare(b))) {
    if (path.extname(bundle) !== ".bundle") {
      continue;
    }
    project.addResourceFile(bundle, { target: targetUuid }, resourcesGroupUuid);
    normalizeAddedFile(project, bundle, "Resources");
  }
}

const ANDROID_VISION_BLOCK_BEGIN = "// BEGIN heituz-mediapipe-vision";
const ANDROID_VISION_BLOCK_END = "// END heituz-mediapipe-vision";
const ANDROID_VISION_PROGUARD_BEGIN = "# BEGIN heituz-mediapipe-vision";
const ANDROID_VISION_PROGUARD_END = "# END heituz-mediapipe-vision";
const ANDROID_MEDIAPIPE_DEPENDENCY = "com.google.mediapipe:tasks-vision:1.2.3";
const ANDROID_MODELS_RELATIVE_DIR = "../../../../ui/public/retouch/models";

function applyAndroidProguardRules(content) {
  const block = [
    ANDROID_VISION_PROGUARD_BEGIN,
    "-keep class com.heituz.vision.HeituzVision { *; }",
    "-keep class com.google.mediapipe.framework.MediaPipeException { *; }",
    "-keep class com.google.mediapipe.framework.Packet { *; }",
    "-keep class com.google.mediapipe.framework.PacketCallback { *; }",
    "-keep class com.google.mediapipe.framework.PacketListCallback { *; }",
    "-keep class com.google.mediapipe.framework.PacketWithHeaderCallback { *; }",
    "-keep class com.google.mediapipe.framework.PacketCreator { *; }",
    "-keep class com.google.mediapipe.framework.ProtoUtil$SerializedMessage { *; }",
    "-keep class com.google.mediapipe.framework.TextureReleaseCallback { *; }",
    "-keep class com.google.common.flogger.** { *; }",
    "-keepclassmembers class * extends com.google.protobuf.GeneratedMessageLite { <fields>; }",
    ANDROID_VISION_PROGUARD_END,
  ].join("\n");
  const beginIndex = content.indexOf(ANDROID_VISION_PROGUARD_BEGIN);
  if (beginIndex !== -1) {
    const endIndex = content.indexOf(ANDROID_VISION_PROGUARD_END, beginIndex);
    if (endIndex === -1) {
      throw new Error(
        `withMediaPipeVision: unterminated marker block ${ANDROID_VISION_PROGUARD_BEGIN}`,
      );
    }
    return `${content.slice(0, beginIndex)}${block}${content.slice(endIndex + ANDROID_VISION_PROGUARD_END.length)}`;
  }
  const trimmed = content.trimEnd();
  return trimmed ? `${trimmed}\n\n${block}\n` : `${block}\n`;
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

function applyAndroidAppBuildGradle(content) {
  const modelIncludes = MODEL_BASENAMES.map((name) => `"${name}"`).join(", ");
  const block = [
    ANDROID_VISION_BLOCK_BEGIN,
    "android {",
    "    androidResources {",
    '        noCompress += ["tflite", "task"]',
    "    }",
    "    sourceSets {",
    "        main {",
    '            assets.srcDir(layout.buildDirectory.dir("generated/visionAssets").get().asFile)',
    "        }",
    "    }",
    "}",
    "",
    'def syncVisionModels = tasks.register("syncVisionModels", Sync) {',
    `    from(file("${ANDROID_MODELS_RELATIVE_DIR}")) {`,
    `        include(${modelIncludes})`,
    "    }",
    '    into(layout.buildDirectory.dir("generated/visionAssets/models"))',
    "}",
    "",
    'tasks.named("preBuild").configure {',
    "    dependsOn(syncVisionModels)",
    "}",
    "",
    "dependencies {",
    `    implementation("${ANDROID_MEDIAPIPE_DEPENDENCY}")`,
    "}",
    ANDROID_VISION_BLOCK_END,
  ].join("\n");

  const beginIndex = content.indexOf(ANDROID_VISION_BLOCK_BEGIN);
  if (beginIndex !== -1) {
    const endIndex = content.indexOf(ANDROID_VISION_BLOCK_END, beginIndex);
    if (endIndex === -1) {
      throw new Error(`withMediaPipeVision: unterminated marker block ${ANDROID_VISION_BLOCK_BEGIN}`);
    }
    return `${content.slice(0, beginIndex)}${block}${content.slice(endIndex + ANDROID_VISION_BLOCK_END.length)}`;
  }
  return `${content.trimEnd()}\n\n${block}\n`;
}

// Same shape as withRetouchBridge: register every mod synchronously. Nesting
// withXcodeProject inside the dangerous mod's callback would run too late and
// drop the xcodeproj edits.
const withMediaPipeVision = (config) => {
  config = withDangerousMod(config, ["ios", (innerConfig) => runPrepareScript(innerConfig)]);
  config = withXcodeProject(config, (innerConfig) => {
    applyMediaPipeVision(innerConfig.modResults);
    return innerConfig;
  });
  config = withAppBuildGradle(config, (innerConfig) => {
    innerConfig.modResults.contents = applyAndroidAppBuildGradle(innerConfig.modResults.contents);
    return innerConfig;
  });
  config = withAndroidProguardRules(config);
  return config;
};

module.exports = withMediaPipeVision;

module.exports.applyMediaPipeVision = applyMediaPipeVision;
module.exports.applyAndroidAppBuildGradle = applyAndroidAppBuildGradle;
module.exports.applyAndroidProguardRules = applyAndroidProguardRules;
