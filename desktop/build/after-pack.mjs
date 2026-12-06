/** electron-builder afterPack: prove the bundle is runnable, then sign loose Mach-O sidecars. */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import signExtraBinaries from './sign-extra-binaries.mjs';
import verifyBundledDependencies from './verify-bundled-deps.mjs';
import verifyNativeBinaries from './verify-native-binaries.mjs';
import verifyProductBuild from './verify-product-build.mjs';

export const LOCAL_APP_UPDATE_YAML = 'provider: generic\nurl: http://127.0.0.1/\nupdaterCacheDirName: heituz-updater\n';

export default async function afterPack(context) {
  verifyBundledDependencies(context);
  verifyProductBuild(context);
  verifyNativeBinaries(context);
  if (context.electronPlatformName === 'darwin' && process.env.IMGGEN2_SIGNING_MODE === 'developer-id') {
    const app = context.packager.appInfo.productFilename + '.app';
    writeFileSync(join(context.appOutDir, app, 'Contents/Resources/app-update.yml'), LOCAL_APP_UPDATE_YAML);
  }
  await signExtraBinaries(context);
}
