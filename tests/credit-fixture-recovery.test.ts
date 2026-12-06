import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import { executionTestProcess } from './_executionTestProcess.ts';
import type { RuntimeContext } from '../lib/runtimeContext.ts';
if (executionTestProcess(import.meta.url)) {
  const root=await mkdtemp(join(tmpdir(),'imggen2-credit-recovery-'));
  Object.assign(process.env,{HOME:root,IMGGEN2_CONFIG_DIR:root,DOTENV_CONFIG_PATH:join(root,'empty.env'),IMGGEN2_LOG_LEVEL:'silent'});
  await writeFile(join(root,'empty.env'),'');await writeFile(join(root,'config.json'),'{}');
  const {createCreditFixtureRuntime}=await import('../lib/credits/fixtureRuntime.ts');
  const {createFixtureArtifacts}=await import('../lib/credits/fixtureArtifacts.ts');
  const {listHistoryRows}=await import('../lib/historyList.ts');
  const {listTerminalJobs}=await import('../lib/inflight.ts');
  test.after(async()=>{(await import('../lib/db.ts')).closeDb();await rm(root,{recursive:true,force:true});});
  const data={modelId:'fixture-standard',prompt:'fixture saved locally',options:{aspectRatio:'1:1',resolution:'1K'}};
  const ctx={rootDir:root,config:{storage:{configDir:join(root,'.credit-fixture-data')}}} as RuntimeContext;
  test('normal DB reopen and new UI session resume owned jobs/files without another submit or ledger entry',async()=>{
    const filename=join(root,'ledger.sqlite');let db=new Database(filename);
    db.exec('CREATE TABLE _meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
    let runtime=createCreditFixtureRuntime(db),artifacts=createFixtureArtifacts(ctx,runtime);
    const token=runtime.newSession(),account=runtime.account(token)!,other=runtime.account(runtime.newSession())!;
    async function seed(outcome:string) {
      const q=runtime.service.quote(account,data),job=runtime.service.reserve(account,q.quoteId,outcome,data);
      runtime.setOutcome(job.requestId,outcome);artifacts.track(account,job.requestId);
      await runtime.service.execute(account,job.requestId);return job.requestId;
    }
    const done=await seed('success');await runtime.service.reconcile(account,done);await runtime.service.reconcile(account,done);
    // Fault after immutable file write but before the credit saved checkpoint.
    const save=runtime.service.saveResult;runtime.service.saveResult=()=>{throw Error('fixture checkpoint unavailable');};
    await assert.rejects(artifacts.save(account,done),/checkpoint unavailable/);runtime.service.saveResult=save;
    const before=(await listHistoryRows(artifacts.generatedDir)).find(row=>row.requestId===done)!;
    assert.ok(before);const original=await readFile(join(artifacts.generatedDir,before.filename));
    const unknown=await seed('unknown'),pending=await seed('pending');
    // Pending fixture outcome resolves to success, but no query is made before shutdown.
    assert.equal(runtime.service.status(account,pending).state,'accepted');
    const receipts=()=>db.prepare("SELECT value FROM _meta WHERE key LIKE 'provider.kie.%'").all();
    const creates=receipts().length;assert.equal(creates,3);
    const reserved=runtime.store.wallet(account);db.close();
    db=new Database(filename);runtime=createCreditFixtureRuntime(db);artifacts=createFixtureArtifacts(ctx,runtime);
    assert.equal(runtime.account(token),account);
    const restored=await artifacts.restore(account);assert.equal(restored.length,3);
    assert.equal((await artifacts.restore(other)).length,0);assert.deepEqual(runtime.store.wallet(account),reserved);
    await assert.rejects(artifacts.image(other,done),/JOB_NOT_FOUND/);
    await artifacts.save(account,done);await runtime.service.reconcile(account,pending);await runtime.service.reconcile(account,pending);
    await Promise.all([artifacts.save(account,pending),artifacts.save(account,pending)]);
    for(let i=0;i<3;i++){await runtime.service.reconcile(account,unknown);await artifacts.image(account,done);await artifacts.image(account,pending);}
    assert.equal(receipts().length,creates);assert.equal(runtime.service.status(account,unknown).state,'unknown');
    assert.deepEqual(runtime.store.wallet(account),{available:9,held:7,spent:14});
    for(const id of [done,pending])assert.deepEqual(runtime.store.ledger(id).map(row=>row.kind),['reserve','commit']);
    assert.deepEqual(runtime.store.ledger(unknown).map(row=>row.kind),['reserve']);
    const rows=await listHistoryRows(artifacts.generatedDir);assert.equal(rows.length,2);
    assert.deepEqual(await readFile(join(artifacts.generatedDir,before.filename)),original);
    assert.equal(listTerminalJobs().find(row=>row.requestId===done)?.status,'completed');db.close();
  });
}
