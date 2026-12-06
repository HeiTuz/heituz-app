import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { packagedAppDir } from './verify-bundled-deps.mjs';

export const PRODUCT_MARKER = { namespace: 'imggen2', key: 'distribution', value: 'product' };

export function packagedDistribution(appDir) {
  const manifest = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8'));
  return manifest?.[PRODUCT_MARKER.namespace]?.[PRODUCT_MARKER.key];
}

// Only build-local.sh's development build sets this; every other build, including the public ones, must be the product.
export function requestedDistribution(env = process.env) {
  return env.IMGGEN2_BUILD_DISTRIBUTION === 'development' ? 'development' : PRODUCT_MARKER.value;
}

export default function verifyProductBuild(context, env = process.env) {
  const appDir = packagedAppDir(context);
  const requested = requestedDistribution(env);
  if (packagedDistribution(appDir) !== requested) {
    throw new Error('[product-build] packaged package.json lacks ' + PRODUCT_MARKER.namespace + '.' + PRODUCT_MARKER.key
      + '=' + requested + '. Without it the packaged server runs as a development tree.');
  }
  console.log('[product-build] packaged app is marked as the ' + requested + ': ' + appDir);
}
