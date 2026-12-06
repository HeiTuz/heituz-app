import { create } from 'zustand';
import type { CreditInput, CreditQuote, Wallet } from '../../../lib/credits/types';
import { creditFixtureApi, type CreditFixtureApi, type FixtureJob } from '../lib/creditFixtureApi';
type State = {
  ready: boolean; initializing: boolean; modelId: string; ratio: string; resolution: string; outcome: string; pricingConfigured: boolean; pricingLabel:string; policyVersion:string; resolutions:string[];
  wallet: Wallet | null; models: {id:string;label:string}[]; quote: CreditQuote | null; quoteKey: string; attemptKey: string;
  revision: number; busy: boolean; quoting: boolean; error: string; job: FixtureJob | null; jobs: FixtureJob[];
  initialize(): Promise<void>; invalidate(): void; requestQuote(input: CreditInput): Promise<void>;
  execute(input: CreditInput): Promise<void>; refresh(): Promise<void>; select(id: string): void;
};
type Store = { getState(): State; setState(value: Partial<State>): void };
const key = (input: CreditInput) => JSON.stringify(input);
function fail(store: Store, error: unknown) { store.setState({error:error instanceof Error ? error.message : 'CREDIT_FIXTURE_ERROR'}); }
async function initialize(store: Store, api: CreditFixtureApi) {
  if (store.getState().ready || store.getState().initializing) return;
  store.setState({initializing:true});
  try { await api.session(); const status = await api.status(); const {jobs} = await api.jobs();
    store.setState({ready:true, wallet:status.wallet, models:status.models, pricingConfigured:status.pricingConfigured, jobs, job:jobs[0]??null,
      modelId:status.models.some(m=>m.id===store.getState().modelId)?store.getState().modelId:status.models[0]?.id??store.getState().modelId,
      pricingLabel:status.pricingLabel??'시험 가격',policyVersion:status.policyVersion??'TEST-NOT-SALES',resolutions:status.resolutions??['1K','2K']});
    await refresh(store,api);
  } catch (error) { fail(store,error); }
  finally { store.setState({initializing:false}); }
}
function invalidate(store: Store) {
  store.setState({revision:store.getState().revision+1, quote:null, quoteKey:'', attemptKey:'', error:'', quoting:false});
}
async function requestQuote(store: Store, api: CreditFixtureApi, input: CreditInput) {
  invalidate(store); const revision=store.getState().revision;
  store.setState({quoting:true});
  try { const quote=await api.quote(input);
    if (revision === store.getState().revision) store.setState({quote,quoteKey:key(input),attemptKey:crypto.randomUUID(),error:''});
  } catch(error) { if (revision === store.getState().revision) fail(store,error); }
  finally { if (revision === store.getState().revision) store.setState({quoting:false}); }
}
async function execute(store: Store, api: CreditFixtureApi, input: CreditInput) {
  const s=store.getState();
  if (s.busy) return;
  if (!s.quote || s.quoteKey!==key(input)) { store.setState({error:'CREDIT_QUOTE_INVALID'}); return; }
  if (s.quote.expiresAt<=Date.now()) { store.setState({error:'CREDIT_QUOTE_EXPIRED'}); return; }
  if (s.jobs.some(job=>job.quoteId===s.quote?.quoteId)) return;
  store.setState({busy:true,error:''});
  try { const job=await api.submit(input,s.quote.quoteId,s.attemptKey,s.outcome); store.setState({job, jobs:[job,...store.getState().jobs.filter(row=>row.requestId!==job.requestId)]});
    const status=await api.status(); store.setState({wallet:status.wallet});
  } catch(error) { fail(store,error); }
  finally { store.setState({busy:false}); }
}
async function refresh(store: Store, api: CreditFixtureApi) {
  const current=store.getState().job;
  if (!current || current.state==='failed' || (current.state==='success'&&current.result)) return;
  try { const job=await api.job(current.requestId);
    const latest=store.getState().job;
    store.setState({jobs:store.getState().jobs.map(row=>row.requestId===job.requestId?job:row)});
    if (latest?.requestId===job.requestId && latest.state!=='failed' && !(latest.state==='success'&&latest.result)) store.setState({job});
    const status=await api.status(); store.setState({wallet:status.wallet});
  } catch(error) { fail(store,error); }
}
export function createCreditFixtureStore(api: CreditFixtureApi=creditFixtureApi) {
  let store: Store;
  const bound=create<State>(()=>({ready:false,initializing:false,modelId:'fixture-standard',ratio:'1:1',resolution:'1K',outcome:'success',pricingConfigured:false,pricingLabel:'시험 가격',policyVersion:'TEST-NOT-SALES',resolutions:['1K','2K'],
    wallet:null,models:[],quote:null,quoteKey:'',attemptKey:'',revision:0,busy:false,quoting:false,error:'',job:null,jobs:[],
    initialize:()=>initialize(store,api),invalidate:()=>invalidate(store),requestQuote:input=>requestQuote(store,api,input),
    execute:input=>execute(store,api,input),refresh:()=>refresh(store,api),
    select:id=>{const job=store.getState().jobs.find(row=>row.requestId===id);if(job){store.setState({job,error:''});void refresh(store,api);}}}));
  store=bound; return bound;
}
export const useCreditFixtureStore=createCreditFixtureStore();
