import assert from "node:assert/strict";
import { test } from "node:test";
import { loadUiModule } from "./_renderUi.ts";
import { previewLocalRequestAllowed } from "../lib/offlinePreview.ts";

interface Client {
  inputs(data: Record<string, unknown>): Array<{ elementId: string | null; referencePaths?: unknown }>;
  mpw(data: Record<string, unknown>): Promise<Array<{ dataUrl: string; name: string }>>;
  signature(data: Record<string, unknown>): string;
  calls: string[];
}
const client = await loadUiModule<Client>(`
  import { collectElementInputs } from './ui/src/lib/nodeElementInputs';
  import { workflowMpwReferences, workflowReferenceSignature } from './ui/src/lib/mpwReferences';
  import { calls } from './ui/src/lib/image';
  export { calls };
  const graph = data => ({ nodes: [{id:'load',type:'elementReferenceNode',data:{nodeType:'element-reference',elementId:null,elementName:'Loaded',missing:false,...data}},
    {id:'gen',type:'imageNode',data:{prompt:''}}], edges:[{id:'link',source:'load',target:'gen',targetHandle:'img1'}] });
  export const inputs = data => { const g=graph(data); return collectElementInputs(g.nodes,g.edges,['gen']); };
  export const mpw = data => { const g=graph(data); return workflowMpwReferences(g.nodes,g.edges,'gen',new AbortController().signal); };
  export const signature = data => { const g=graph(data); return workflowReferenceSignature(g.nodes,g.edges,'gen'); };
`, [{ name: "reference-file-reader", setup(builder) {
  builder.onResolve({ filter: /(?:^|\/)image$/ }, () => ({ path: "reader", namespace: "reference-reader" }));
  builder.onLoad({ filter: /.*/, namespace: "reference-reader" }, () => ({ loader: "js", contents: `
    export const calls=[];
    export async function fetchAsDataUrl(url){ calls.push(url); if(url.includes('missing'))throw Error('Missing file');
      return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0d8AAAAASUVORK5CYII='; }
  ` }));
} }]);

test("offline library selection permits reading a stored asset but not mutating it", () => {
  const path = `/api/assets/a_${"0".repeat(26)}`;
  assert.equal(previewLocalRequestAllowed("GET", path), true);
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) assert.equal(previewLocalRequestAllowed(method, path), false);
  for (const path of ["/api/assets/all", "/api/assets/derived", "/api/assets/a_invalid"]) assert.equal(previewLocalRequestAllowed("GET", path), false);
});

test("upstream collection carries direct paths without inventing asset IDs", () => {
  const input = client.inputs({ referencePaths: ["one.png", "assets/two.webp"] })[0];
  assert.equal(input?.elementId, null);
  assert.deepEqual(input?.referencePaths, ["one.png", "assets/two.webp"]);
});

test("invalid direct paths are rejected before reading files", async () => {
  client.calls.length = 0;
  await assert.rejects(client.mpw({ referencePaths: ["../outside.png"] }), { code: "MPW_INVALID_REFERENCE" });
  assert.deepEqual(client.calls, []);
});

test("MPW reads loaded files and changing their paths invalidates the input signature", async () => {
  const refs = await client.mpw({ referencePaths: ["one.png"] });
  assert.equal(refs.length, 1);
  assert.equal(refs[0]?.name, "Loaded");
  assert.notEqual(client.signature({ referencePaths: ["one.png"] }), client.signature({ referencePaths: ["two.png"] }));
  await assert.rejects(client.mpw({ referencePaths: ["missing.png"] }));
});
