const path = require("node:path");
const { existsSync, readFileSync } = require("node:fs");
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);
const repository = path.resolve(__dirname, "../..");
const presetUrl = readFileSync(path.join(repository, "config.ts"), "utf8")
  .match(/^export const DEFAULT_PRESET_FEED_URL = "([^"]+)";$/m)?.[1];
if (!presetUrl) throw new Error("Missing DEFAULT_PRESET_FEED_URL in config.ts");
process.env.EXPO_PUBLIC_HEITUZ_PRESET_FEED_URL = presetUrl;
config.watchFolders.push(...[
  "mobile/modules/render", "mobile/app", "shared", "lib/presetFeed", "node_modules/zod",
  "ui/src/components/icons", "ui/src/components/canvas-mode/retouch", "ui/src/lib", "ui/src/i18n",
].map((directory) => path.join(repository, directory)));
config.resolver.extraNodeModules = {
  ...config.resolver.extraNodeModules,
  zod: path.join(repository, "node_modules/zod"),
};
config.resolver.nodeModulesPaths.push(path.join(__dirname, "node_modules"));
const defaultResolveRequest = config.resolver.resolveRequest;
const nodeModulesSegment = `${path.sep}node_modules${path.sep}`;
// NodeNext `.ts` files in shared/ and lib/ write explicit `.js` specifiers; ignore sibling `build:server` `.js` outputs when `.ts`/`.tsx` exists.
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const fallback = defaultResolveRequest ?? context.resolveRequest;
  if (
    moduleName.startsWith(".") &&
    moduleName.endsWith(".js") &&
    !context.originModulePath.includes(nodeModulesSegment)
  ) {
    const stem = path.resolve(path.dirname(context.originModulePath), moduleName.slice(0, -3));
    const tsExt = existsSync(`${stem}.ts`) ? ".ts" : existsSync(`${stem}.tsx`) ? ".tsx" : null;
    if (tsExt) {
      return fallback(context, `${moduleName.slice(0, -3)}${tsExt}`, platform);
    }
  }
  return fallback(context, moduleName, platform);
};

module.exports = config;
