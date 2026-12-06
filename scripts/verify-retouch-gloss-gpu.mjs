import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir, mkdtemp } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const repo = resolve(import.meta.dirname, "..");
const require = createRequire(join(repo, "ui/package.json"));
const { build } = require("esbuild");
const out = process.argv[2] ? resolve(process.argv[2]) : await mkdtemp(join(tmpdir(), "imggen2-gloss-gpu-"));
await mkdir(out, { recursive: true });
const sha = value => createHash("sha256").update(value).digest("hex");
const sources = ["skinGlossComposite.ts", "skinSurfaceComposite.ts", "skinSurfaceCompositeShader.ts"];
const hashes = Object.fromEntries(await Promise.all(sources.map(async file => [file,
  sha(await readFile(join(repo, "ui/src/lib/retouch", file)))])));
const bundle = (await build({ entryPoints: [join(repo, "scripts/lib/retouch-gloss-gpu-fixture.mjs")],
  bundle: true, write: false, format: "iife", globalName: "GlossGpuCheck" })).outputFiles[0].text;
const html = '<!doctype html><html lang="ko"><meta charset="utf-8"><title>광택 GPU 회귀 검증</title><pre id="result">실행 중</pre><script>'
  + bundle + '\ntry{const result=GlossGpuCheck.runSkinGlossGpuChecks(document.createElement("canvas"));'
  + 'fetch("/report",{method:"POST",body:JSON.stringify(result)}).then(r=>r.json()).then(r=>document.querySelector("#result").textContent=JSON.stringify(r));}'
  + 'catch(error){const result={pass:false,error:String(error.stack??error)};document.querySelector("#result").textContent=result.error;fetch("/report",{method:"POST",body:JSON.stringify(result)});}</script></html>';

async function receive(req, res) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 1024 * 1024) throw new Error("GPU 보고서 크기 초과");
    chunks.push(chunk);
  }
  const result = JSON.parse(Buffer.concat(chunks));
  for (const file of sources) {
    if (sha(await readFile(join(repo, "ui/src/lib/retouch", file))) !== hashes[file]) throw new Error("시험 중 제품 소스 변경");
  }
  const pass = result.pass === true && result.cases === 1920 && result.cpuMaxByteError <= 1
    && result.alphaError === 0 && result.outsideError === 0 && result.chain?.length === 12;
  const report = { ...result, pass, hashes, bundleSha256: sha(bundle), scope: "독립 CPU bilinear 수치 기준과 실제 WebGL2 제품 경로 대조. Native 자산·전체효과·UI 검증 없음." };
  await writeFile(join(out, "report.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  const { rows: _rows, ...summary } = report;
  res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(summary));
  console.log(JSON.stringify({ ...summary, output: join(out, "report.json") }));
  process.exitCode = pass ? 0 : 1;
  server.close();
}

const server = createServer((req, res) => {
  res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'none'");
  if (req.url === "/report" && req.method === "POST") {
    void receive(req, res).catch(error => {
      console.error(error); res.statusCode = 500; res.end(String(error)); process.exitCode = 1; server.close();
    });
  } else if (req.url === "/") {
    res.setHeader("Content-Type", "text/html;charset=utf-8"); res.end(html);
  } else { res.statusCode = 404; res.end(); }
});
await new Promise(resolveListen => server.listen(0, "127.0.0.1", resolveListen));
const address = server.address();
if (!address || typeof address === "string") throw new Error("GPU 시험 서버 주소 없음");
console.log(JSON.stringify({ url: `http://127.0.0.1:${address.port}`, output: out, hashes }));
