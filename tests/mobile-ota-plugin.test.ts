import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const withHeituzOta = require('../mobile/engine-harness/plugins/withHeituzOta.cjs');

test('withHeituzOta resolves default harness and custom release package/project names cleanly', () => {
  const {
    readOtaConstants,
    resolveAndroidPackage,
    resolveIosProjectName,
    buildKotlinOtaSource,
    buildKotlinSplashActivitySource,
  } = withHeituzOta._internal;

  assert.equal(resolveAndroidPackage({}), 'com.heituz.engineharness');
  assert.equal(resolveAndroidPackage({ android: { package: 'com.heituz.app' } }), 'com.heituz.app');

  assert.equal(resolveIosProjectName({}, {}), 'HeiTuzEngineHarness');
  assert.equal(resolveIosProjectName({ name: 'HeiTuz' }, {}), 'HeiTuz');
  assert.equal(resolveIosProjectName({ name: 'HeiTuz App!' }, { projectName: 'HeiTuzRelease' }), 'HeiTuzRelease');

  const constants = readOtaConstants();
  const otaDefault = buildKotlinOtaSource(constants);
  assert.ok(otaDefault.startsWith('package com.heituz.engineharness\n'));

  const otaRelease = buildKotlinOtaSource({ ...constants, androidPackage: 'com.heituz.app' });
  assert.ok(otaRelease.startsWith('package com.heituz.app\n'));

  const splashRelease = buildKotlinSplashActivitySource({ ...constants, androidPackage: 'com.heituz.app' });
  assert.ok(splashRelease.startsWith('package com.heituz.app\n'));
});
