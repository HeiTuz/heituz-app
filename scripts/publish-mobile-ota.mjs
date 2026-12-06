#!/usr/bin/env node
/**
 * Build, Hermes-compile, ECDSA P-256 sign, and atomically publish self-hosted OTA bundles
 * to Oracle (`oracle-free:/data/heituz-ota/{ios,android}/`).
 *
 * Usage:
 *   node scripts/publish-mobile-ota.mjs [--platform ios|android] [--cloud-url https://...] [--notes "..."] [--keep-ssh-agent] [--dry-run]
 */
import { execFileSync } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const harnessDir = join(root, "mobile", "engine-harness");
const hermesc = join(harnessDir, "node_modules", "hermes-compiler", "hermesc", "osx-bin", "hermesc");
const defaultKeyPath = join(homedir(), ".config", "heituz", "ota-signing-key.pem");
const defaultCloudUrl = "https://heituz-cloud.203.0.113.10.sslip.io";

function parseArgs(argv) {
  const envCloudUrl = (process.env.EXPO_PUBLIC_HEITUZ_CLOUD_URL || defaultCloudUrl).trim().replace(/\/+$/, "");
  const out = {
    platforms: ["ios", "android"],
    notes: "",
    dryRun: false,
    host: "oracle-free",
    keyPath: defaultKeyPath,
    cloudUrl: envCloudUrl,
    keepSshAgent: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--platform" && argv[i + 1]) {
      const p = argv[++i];
      if (p !== "ios" && p !== "android") throw new Error(`Invalid --platform: ${p}`);
      out.platforms = [p];
    } else if (arg === "--notes" && argv[i + 1]) {
      out.notes = argv[++i];
    } else if (arg === "--dry-run") {
      out.dryRun = true;
    } else if (arg === "--host" && argv[i + 1]) {
      out.host = argv[++i];
    } else if (arg === "--key" && argv[i + 1]) {
      out.keyPath = argv[++i];
    } else if (arg === "--cloud-url" && argv[i + 1]) {
      out.cloudUrl = argv[++i].trim().replace(/\/+$/, "");
    } else if (arg === "--keep-ssh-agent") {
      out.keepSshAgent = true;
    }
  }
  return out;
}

function readOtaConstants() {
  const src = readFileSync(join(root, "shared", "cloud", "ota.ts"), "utf8");
  const runtimeVersion = /export const OTA_RUNTIME_VERSION = '([^']+)'/.exec(src)?.[1];
  const publicKeySpkiB64 = /export const OTA_PUBLIC_KEY_SPKI_B64 =\s*'([^']+)'/.exec(src)?.[1];
  if (!runtimeVersion || !publicKeySpkiB64) {
    throw new Error("Could not read OTA_RUNTIME_VERSION or OTA_PUBLIC_KEY_SPKI_B64 from shared/cloud/ota.ts");
  }
  return { runtimeVersion, publicKeySpkiB64 };
}

function canonicalPayload(m) {
  return [
    "heituz-ota-v1",
    m.platform,
    m.runtimeVersion,
    m.bundleId,
    m.sha256,
    String(m.size),
    m.publishedAt,
  ].join("\n");
}

function gitShortSha() {
  try {
    return execFileSync("git", ["rev-parse", "--short=8", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  } catch {
    return "local";
  }
}

function buildBundle(platform, workDir, cloudUrl) {
  const jsOut = join(workDir, `${platform}.bundle.js`);
  const hbcOut = join(workDir, `${platform}.bundle.hbc`);
  const assetsDir = join(workDir, `${platform}-assets`);
  mkdirSync(assetsDir, { recursive: true });

  console.log(`[ota] Exporting ${platform} JS bundle (${cloudUrl})...`);
  execFileSync(
    "bash",
    [
      join(root, "scripts", "isolated.sh"),
      "bash",
      "-lc",
      `cd "${harnessDir}" && EXPO_PUBLIC_HEITUZ_PREVIEW=1 EXPO_PUBLIC_HEITUZ_CLOUD_URL="${cloudUrl}" npx expo export:embed --platform ${platform} --dev false --minify true --entry-file index.ts --bundle-output "${jsOut}" --assets-dest "${assetsDir}"`,
    ],
    { cwd: root, stdio: "inherit" },
  );

  console.log(`[ota] Compiling ${platform} Hermes bytecode (.hbc)...`);
  execFileSync(hermesc, ["-emit-binary", "-O", "-out", hbcOut, jsOut], { stdio: "inherit" });
  const bytes = readFileSync(hbcOut);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return { hbcOut, sha256, size: bytes.byteLength };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!existsSync(hermesc)) throw new Error(`hermesc not found at ${hermesc}`);
  if (!existsSync(args.keyPath)) throw new Error(`OTA signing key not found at ${args.keyPath}`);
  console.log("[ota] Running mobile TSX typecheck...");
  execFileSync("bash", [join(root, "scripts", "isolated.sh"), "npm", "run", "typecheck:mobile"], { cwd: root, stdio: "inherit" });

  const { runtimeVersion, publicKeySpkiB64 } = readOtaConstants();
  const privateKey = createPrivateKey(readFileSync(args.keyPath, "utf8"));
  const publicKey = createPublicKey({
    key: Buffer.from(publicKeySpkiB64, "base64"),
    format: "der",
    type: "spki",
  });

  const now = new Date();
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z").slice(0, 15);
  const bundleId = `${stamp}-${gitShortSha()}`;
  const publishedAt = now.toISOString();
  const workDir = mkdtempSync(join(tmpdir(), "heituz-ota-publish-"));

  const sshEnv = { ...process.env };
  const sshOpts = ["-o", "BatchMode=yes"];
  if (!args.keepSshAgent) {
    delete sshEnv.SSH_AUTH_SOCK;
    sshOpts.push("-o", "IdentityAgent=none");
  }

  try {
    for (const platform of args.platforms) {
      const { hbcOut, sha256, size } = buildBundle(platform, workDir, args.cloudUrl);
      const manifest = {
        schema: "heituz.ota.v1",
        platform,
        runtimeVersion,
        bundleId,
        sha256,
        size,
        bundlePath: `/v1/ota/${platform}/bundles/${sha256}.hbc`,
        publishedAt,
        ...(args.notes ? { notes: args.notes } : {}),
      };
      const canonical = canonicalPayload(manifest);
      const signature = sign("sha256", Buffer.from(canonical, "utf8"), privateKey).toString("base64");
      const verified = verify("sha256", Buffer.from(canonical, "utf8"), publicKey, Buffer.from(signature, "base64"));
      if (!verified) {
        throw new Error(`Signature self-check failed for ${platform}: private key does not match OTA_PUBLIC_KEY_SPKI_B64`);
      }
      const signedManifest = { ...manifest, signature };
      const manifestPath = join(workDir, `${platform}-manifest.json`);
      writeFileSync(manifestPath, JSON.stringify(signedManifest, null, 2) + "\n", "utf8");
      console.log(`[ota] Signed ${platform}: bundleId=${bundleId} sha256=${sha256.slice(0, 12)}... size=${size}`);

      if (args.dryRun) continue;

      const remoteTmpBundle = `/tmp/ota-${platform}-${sha256}.hbc`;
      const remoteTmpManifest = `/tmp/ota-${platform}-manifest.json`;
      execFileSync("scp", [...sshOpts, hbcOut, `${args.host}:${remoteTmpBundle}`], { stdio: "inherit", env: sshEnv });
      execFileSync("scp", [...sshOpts, manifestPath, `${args.host}:${remoteTmpManifest}`], { stdio: "inherit", env: sshEnv });
      execFileSync(
        "ssh",
        [
          ...sshOpts,
          args.host,
          `set -euo pipefail
mkdir -p /data/heituz-ota/${platform}/bundles
install -m 644 "${remoteTmpBundle}" "/data/heituz-ota/${platform}/bundles/${sha256}.hbc.tmp"
mv "/data/heituz-ota/${platform}/bundles/${sha256}.hbc.tmp" "/data/heituz-ota/${platform}/bundles/${sha256}.hbc"
install -m 644 "${remoteTmpManifest}" "/data/heituz-ota/${platform}/manifest.json.tmp"
mv "/data/heituz-ota/${platform}/manifest.json.tmp" "/data/heituz-ota/${platform}/manifest.json"
rm -f "${remoteTmpBundle}" "${remoteTmpManifest}"
# Keep only the 3 newest .hbc bundles per platform
ls -1t /data/heituz-ota/${platform}/bundles/*.hbc 2>/dev/null | tail -n +4 | xargs -r rm -f
echo "OTA_PUBLISHED ${platform} ${bundleId} ${sha256}"`,
        ],
        { stdio: "inherit", env: sshEnv },
      );
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

main();
