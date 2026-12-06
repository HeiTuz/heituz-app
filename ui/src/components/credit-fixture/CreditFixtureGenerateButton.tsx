import { useEffect, useMemo } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { useCreditFixtureStore } from '../../store/creditFixtureStore';
const errors:Record<string,string>={CREDIT_PRICING_UNAVAILABLE:'가격이 설정되지 않았습니다. 생성할 수 없습니다.',
  CREDIT_QUOTE_EXPIRED:'견적이 만료됐습니다. 새 견적을 받아 주세요.',CREDIT_INSUFFICIENT_BALANCE:'시험 잔액이 부족합니다.',
  CREDIT_QUOTE_INVALID:'옵션이 변경됐습니다. 새 견적을 받아 주세요.',CREDIT_JOB_NOT_FOUND:'이 시험 세션의 작업을 찾을 수 없습니다.'};
export function useCreditFixtureInput() {
  const prompt=useAppStore(s=>s.prompt), modelId=useCreditFixtureStore(s=>s.modelId), ratio=useCreditFixtureStore(s=>s.ratio), resolution=useCreditFixtureStore(s=>s.resolution);
  return useMemo(()=>({modelId,prompt,options:{aspectRatio:ratio,resolution}}),[modelId,prompt,ratio,resolution]);
}
function useQuote(input:ReturnType<typeof useCreditFixtureInput>) {
  const ready=useCreditFixtureStore(s=>s.ready), outcome=useCreditFixtureStore(s=>s.outcome);
  useEffect(()=>{ const s=useCreditFixtureStore.getState();s.invalidate();
    if (!ready || !input.prompt.trim()) return;
    const timer=setTimeout(()=>void s.requestQuote(input),150);return()=>clearTimeout(timer);
  },[ready,input,outcome]);
}
export function CreditFixtureGenerateButton() {
  const s=useCreditFixtureStore(), input=useCreditFixtureInput();useQuote(input);
  const used=!!s.quote && s.jobs.some(job=>job.quoteId===s.quote?.quoteId);
  const blocked=!s.quote || s.quoteKey!==JSON.stringify(input) || s.busy || s.quoting || used;
  return <div className="generate-row credit-fixture-generate">
    <div className="generation-summary" aria-live="polite">
      <span>{s.models.find(m=>m.id===s.modelId)?.label??'시험 모델'} · {s.ratio} · {s.resolution}</span>
      <div className="cost-estimate"><span>차감 예정 · {s.pricingLabel}</span><strong data-testid="credit-quote">{s.quote ? `${s.quote.chargeCredits} 크레딧` : s.quoting ? '견적 확인 중' : !input.prompt.trim() && s.pricingConfigured ? '견적 대기' : '미설정'}</strong></div>
    </div>
    <button className="generate-btn" disabled={blocked} onClick={()=>void s.execute(input)} data-testid="credit-generate">{s.busy?'임시 보류 중':'생성'}</button>
    <button className="modal__btn modal__btn--secondary" disabled={s.busy||!input.prompt.trim()} onClick={()=>void s.requestQuote(input)}>새 견적 받기</button>
    {s.error && <p role="alert" className="credit-fixture-error">{errors[s.error]??'시험 요청을 처리하지 못했습니다. 입력은 보존됐습니다.'}</p>}
    {s.ready&&!s.pricingConfigured&&!s.error&&<p role="alert" className="credit-fixture-error">가격이 설정되지 않았습니다. 생성할 수 없습니다.</p>}
    <CreditFixtureJobStatus/>
    <CreditFixtureLibrary/>
  </div>;
}
function CreditFixtureJobStatus() {
  const s=useCreditFixtureStore(), job=s.job;
  useEffect(()=>{if (!job || (!['accepted','submitting'].includes(job.state)&&!(job.state==='success'&&!job.result))) return;
    const timer=setInterval(()=>void useCreditFixtureStore.getState().refresh(),500);return()=>clearInterval(timer);
  },[job]);
  useEffect(()=>{if(job?.state==='success'&&job.result)useAppStore.setState({currentImage:{image:'',url:job.result.storageKey,filename:job.result.storageKey,model:'로컬 시험 결과',mediaType:'image'},createResultFilename:job.result.storageKey});},[job]);
  const labels:Record<string,string>={reserved:'크레딧 임시 보류',submitting:'제출 확인 중',accepted:'임시 보류 완료 · 생성 대기',success:'완료 · 크레딧 확정',failed:'실패 · 임시 보류 해제',unknown:'unknown · 임시 보류 유지 · 자동 재생성 안 함'};
  return job ? <div className="credit-fixture-job" data-state={job.state} aria-live="polite"><p>최근 실행: {labels[job.state]??job.state}</p>
    {job.state==='unknown'&&<button className="modal__btn" onClick={()=>void s.refresh()}>상태 확인</button>}</div>:null;
}

function CreditFixtureLibrary() {
  const s=useCreditFixtureStore();
  return <div className="credit-fixture-library" aria-label="이 세션의 작업과 저장 결과">
    {s.jobs.length>0&&<p>이 세션의 작업 · 로컬 라이브러리</p>}
    {s.jobs.map(job=><div key={job.requestId}>
      <button className="modal__btn" data-testid="credit-select-job" data-job-id={job.requestId} onClick={()=>s.select(job.requestId)}>
        {job.requestId.slice(0,8)} · {job.state} · {job.chargeCredits} 크레딧</button>
      {job.state==='success'&&job.result&&<a href={job.result.storageKey+'?download=1'} download="local-mock.png">저장된 PNG 다운로드</a>}
    </div>)}
  </div>;
}
