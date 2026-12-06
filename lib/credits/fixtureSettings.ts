import {join} from 'node:path';
import {creditFixtureEnabled} from './fixtureRuntime.js';
/** Explicit opt-in settings for isolated local mock tests, never real accounts. */
export function creditFixtureSettings(rootDir:string,env:NodeJS.ProcessEnv=process.env){
 const profile=env.IMGGEN2_CREDIT_FIXTURE_PROFILE??'default';
 const budget=env.IMGGEN2_CREDIT_FIXTURE_BALANCE;
 if((profile!=='default'||budget!==undefined)&&!creditFixtureEnabled(env))throw Error('CREDIT_FIXTURE_DEVELOPMENT_ONLY');
 if(!['default','test-budget'].includes(profile))throw Error('CREDIT_FIXTURE_PROFILE_REQUIRED');
 if(budget!==undefined&&(!/^[1-9]\d{0,9}$/.test(budget)||Number(budget)>1_000_000_000))throw Error('CREDIT_FIXTURE_BALANCE_INVALID');
 if(budget!==undefined&&Number(budget)!==30&&profile!=='test-budget')throw Error('CREDIT_FIXTURE_PROFILE_REQUIRED');
 // A large finite trial wallet preserves reservation/settlement and unknown holds.
 // Existing sessions and wallets are never replenished or rewritten here.
 return {configDir:join(rootDir,profile==='test-budget'?'.credit-fixture-test-data':'.credit-fixture-data'),
  startingBalance:budget===undefined?30:Number(budget),profile};
}
