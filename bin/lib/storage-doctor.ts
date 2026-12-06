import { inspectGeneratedStorage } from "../../lib/storageMigration.js";
import type { RouteRuntimeContext } from "../../lib/runtimeContext.js";

export async function buildStorageDoctorLines(ctx: RouteRuntimeContext) {
  const status = await inspectGeneratedStorage(ctx);
  const lines = [
    "  Storage",
    `    Current gallery: ${status.generatedDirLabel}`,
    `    Source: ${status.overrides.generatedDir ? "IMGGEN2_GENERATED_DIR" : "default"}`,
    `    Images in current gallery: ${status.targetFileCount}`,
  ];

  lines.push("");
  lines.push("  Next step");
  if (status.state === "unknown") {
    lines.push("    Storage status could not be fully checked.");
  } else if (!status.targetExists) {
    lines.push("    The gallery folder does not exist yet. It is created with the first saved image.");
  } else {
    lines.push("    Current gallery storage looks available.");
  }

  return lines;
}
