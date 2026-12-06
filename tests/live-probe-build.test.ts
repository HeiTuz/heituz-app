import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import ts from "typescript";
import { seedGrokAuth } from "./_grokAuthFixture.ts";
import { getGrokAccessToken } from "../lib/xaiAuth.ts";

function run(code: string, probe: boolean, liveCheck = false): Record<string, unknown> {
  const output = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], {
    cwd: process.cwd(), encoding: "utf8", env: { ...process.env, IMGGEN2_LIVE_PROBE: probe ? "1" : "0", IMGGEN2_LIVE_CHECK: liveCheck ? "1" : "0", IMGGEN2_MAX_REF_COUNT: "20" },
  });
  return JSON.parse(output.trim());
}
const choices = `
  import { initializeLiveProbe, liveProbeHealth } from './lib/liveProbe.ts';
  import { mapSizeToGrokImageParams } from './lib/grokSizeMapper.ts';
  import { normalizeVideoDuration, normalizeVideoAspectRatio, normalizeVideoResolution } from './lib/imageModels.ts';
  import { laneMaxReferences } from './lib/modelCapabilities.ts';
  import { classicOutputOptions } from './lib/engine/classic/outputOptions.ts';
  import { renderFields } from './lib/oauthImages.ts';
  await initializeLiveProbe();
  let options; try { options = classicOutputOptions({ outputCompression: 101, partialImages: 4 }); } catch (error) { options = error.code; }
  console.log(JSON.stringify({ health: liveProbeHealth(), size: mapSizeToGrokImageParams('grok:7:5:4k'),
    duration: normalizeVideoDuration(16), aspect: normalizeVideoAspectRatio('5:2'), resolution: normalizeVideoResolution('4k'),
    refs: laneMaxReferences('oauth', false, 20), grokRefs: laneMaxReferences('grok', false, 20), options,
    fields: renderFields({outputFormat:'jpeg',outputCompression:101,partialImages:4,onPartialImage:()=>{},ctx:{config:{imageLane:{outputCompression:true,partialImages:3}}}}) }));
`;
test("live quota reads only Codex and preserves a 429 without refresh or retry", () => {
  const result = run(`
    import { initializeLiveProbe } from './lib/liveProbe.ts';
    import { registerQuotaRoutes } from './routes/quota.ts';
    import { setCodexSessionStoreForTests } from './lib/codexBackend/client.ts';
    await initializeLiveProbe(); let handler, calls=0, refreshes=0, options, body;
    setCodexSessionStoreForTests({get:async value=>{options=value;return {accessToken:'fixture',accountId:'fixture',isFedRamp:false}},refresh:async()=>{refreshes++;throw Error('unexpected')}});
    globalThis.fetch=async(url)=>{if(!String(url).endsWith('/wham/usage'))throw Error('wrong provider');calls++;return new Response('{}',{status:429})};
    registerQuotaRoutes({get:(_path,fn)=>handler=fn}, {});
    await handler({query:{provider:'codex'}},{json:value=>body=value,status:()=>{throw Error('unexpected')}});
    console.log(JSON.stringify({calls,refreshes,options,body}));
  `, false, true);
  assert.deepEqual(result, { calls: 1, refreshes: 0, options: { allowRefresh: false },
    body: { codex: { provider: "codex", error: true, windows: [], upstreamHttpStatus: 429 } } });
});
test("normal server keeps app limits; the explicit development probe passes range exploration values", () => {
  const normal = run(choices, false), probe = run(choices, true);
  assert.deepEqual(normal.health, {});
  assert.deepEqual(normal.size, { aspect_ratio: "auto", resolution: "1k" });
  assert.equal(normal.refs, 16, "GPT: 16 whatever the cap (live matrix A40)"); assert.equal(normal.grokRefs, 5);
  assert.equal(normal.options, "INVALID_OUTPUT_COMPRESSION");
  assert.deepEqual(probe.size, { aspect_ratio: "7:5", resolution: "4k" });
  assert.deepEqual(probe.duration, { duration: 16 }); assert.deepEqual(probe.aspect, { aspectRatio: "5:2" });
  assert.deepEqual(probe.resolution, { resolution: "4k" });
  assert.equal(probe.refs, 20, "the probe lifts GPT past 16 to find where the endpoint refuses"); assert.equal(probe.grokRefs, 20);
  assert.deepEqual(probe.options, { outputCompression: 101, partialImages: 4 });
  assert.equal((probe.fields as Record<string, unknown>).partial_images, 4);
  assert.equal((probe.fields as Record<string, unknown>).output_compression, 101);
  assert.equal((normal.fields as Record<string, unknown>).output_compression, undefined);
  assert.equal((probe.health as { probe: boolean }).probe, true);
  assert.deepEqual((probe.health as { probeFeatures: string[] }).probeFeatures, ["OAUTH_MAX_EDIT_IMAGES"]);
  const checking = run(choices, false, true);
  assert.deepEqual(checking.health, { liveCheck: true }); assert.equal(checking.refs, 16); assert.equal(checking.grokRefs, 5);
});
test("the packaged build excludes the activation module and cannot enable probing through environment values", () => {
  assert.match(readFileSync("desktop/electron-builder.yml", "utf8"), /!lib\/dev\/liveProbeBuild\.js/);
  const dir = mkdtempSync(join(tmpdir(), "imggen2-production-probe-"));
  try {
    const file = join(dir, "liveProbe.mjs");
    writeFileSync(file, ts.transpileModule(readFileSync("lib/liveProbe.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText);
    const code = `import {initializeLiveProbe,liveProbeHealth} from ${JSON.stringify(pathToFileURL(file).href)}; await initializeLiveProbe(); console.log(JSON.stringify(liveProbeHealth()));`;
    assert.deepEqual(run(code, true), {});
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); }
});
test("live checking never refreshes or repeats a refused GPT or Grok request and stops a 429 poll", () => {
  const result = run(`
    import { initializeLiveProbe } from './lib/liveProbe.ts';
    import { codexUpstream, setCodexSessionStoreForTests } from './lib/codexBackend/client.ts';
    import { withGrokAuthRetry } from './lib/grokRuntime.ts';
    import { isRecoverablePollError } from './lib/grokVideoPoll.ts';
    await initializeLiveProbe(); let posts = 0, refreshes = 0, grok = 0, options;
    const session = {accessToken:'fixture',accountId:'fixture',isFedRamp:false,refreshToken:undefined,path:'/fixture'};
    setCodexSessionStoreForTests({get:async value=>{options=value;return session},refresh:async()=>{refreshes++;return session}});
    globalThis.fetch=async()=>{posts++;return new Response('{}',{status:401})};
    const response=await codexUpstream('/images/generations',{method:'POST',body:'{}'});
    const error=Object.assign(new Error('fixture'),{status:401}); let same=false;
    try {await withGrokAuthRetry({}, {kind:'oauth',token:'fixture'}, undefined, async()=>{grok++;throw error})} catch(caught){same=caught===error}
    console.log(JSON.stringify({posts,refreshes,grok,same,options,status:response.status,recoverable:isRecoverablePollError({code:'GROK_VIDEO_POLL_FAILED',status:429})}));
  `, false, true);
  assert.deepEqual(result, { posts: 1, refreshes: 0, grok: 1, same: true, options: { allowRefresh: false }, status: 401, recoverable: false });
});
test("probe video fields reach the payload and a 400 never falls back to another model", () => {
  const result = run(`
    import { initializeLiveProbe } from './lib/liveProbe.ts';
    import { GROK_VIDEO_MODEL_15 } from './lib/imageModels.ts';
    import { buildVideoGenerationPayload, generateVideoViaGrok } from './lib/grokVideoAdapter.ts';
    await initializeLiveProbe();
    const payload = buildVideoGenerationPayload({prompt:'fixture',mode:'reference-to-video',duration:16,resolution:'1080p',aspectRatio:'5:2',webSearchCalls:0},
      {model:GROK_VIDEO_MODEL_15,referenceImageUrls:Array(15).fill('https://fixture.invalid/image.png'),referenceAudios:Array(4).fill('fixture')});
    let posts=0, code; globalThis.fetch=async()=>{posts++;return new Response('fixture rejection',{status:400})};
    try {await generateVideoViaGrok('fixture',{config:{grokProvider:{}}},{model:GROK_VIDEO_MODEL_15,mode:'image-to-video',sourceImage:'data:image/png;base64,YQ==',plannedPrompt:'fixture',credential:{kind:'oauth',token:'fixture'},requestId:'video-fixture'})} catch(error){code=error.code}
    console.log(JSON.stringify({refs:payload.reference_images.length,voices:payload.reference_audios.length,duration:payload.duration,resolution:payload.resolution,aspect:payload.aspect_ratio,posts,code}));
  `, true);
  assert.deepEqual(result, { refs: 15, voices: 4, duration: 16, resolution: "1080p", aspect: "5:2", posts: 1, code: "GROK_VIDEO_REQUEST_FAILED" });
});
test("an expired Grok session with refresh disabled asks for login without a token request", async (t) => {
  const fixture = seedGrokAuth({ expiresAt: Date.now() - 1000 });
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("refresh must not send"); });
  try {
    await assert.rejects(getGrokAccessToken({ configDir: fixture.configDir, allowRefresh: false }), { code: "GROK_AUTH_REQUIRED" });
    assert.equal(fetch.mock.callCount(), 0);
  } finally { fixture.cleanup(); }
});
test("live quota does not refresh an expired Grok fixture", () => {
  const result = run(`
    import { initializeLiveProbe } from './lib/liveProbe.ts';
    import { fetchGrokBilling } from './routes/quota.ts';
    import { seedGrokAuth } from './tests/_grokAuthFixture.ts';
    await initializeLiveProbe(); const fixture=seedGrokAuth({expiresAt:Date.now()-1000}); let calls=0;
    globalThis.fetch=async()=>{calls++;throw Error('unexpected refresh')};
    try {console.log(JSON.stringify({quota:await fetchGrokBilling(fixture.configDir),calls}))} finally {fixture.cleanup()}
  `, false, true);
  assert.deepEqual(result, { quota: { provider: "grok", authenticated: false, windows: [] }, calls: 0 });
});
