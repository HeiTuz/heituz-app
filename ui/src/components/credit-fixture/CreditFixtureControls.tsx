import { Select } from '../controls';
import { OptionGroup } from '../OptionGroup';
import { useCreditFixtureStore } from '../../store/creditFixtureStore';
export function CreditFixtureModels() {
  const s=useCreditFixtureStore();
  return <Select ariaLabel="시험 판매 모델" items={s.models.map(m=>({value:m.id,label:m.label}))} value={s.modelId}
    onChange={modelId=>{s.invalidate();useCreditFixtureStore.setState({modelId});}} />;
}
export function CreditFixtureControls() {
  const s=useCreditFixtureStore();
  const change=(value:Partial<{ratio:string;resolution:string;outcome:string}>)=>{s.invalidate();useCreditFixtureStore.setState(value);};
  return <aside className="right-panel credit-fixture-controls">
    <h2>생성 옵션</h2>
    <OptionGroup title="종횡비" items={['1:1','16:9'].map(value=>({value,label:value}))} value={s.ratio} onChange={ratio=>change({ratio})}/>
    <OptionGroup title="해상도" items={s.resolutions.map(value=>({value,label:value}))} value={s.resolution} onChange={resolution=>change({resolution})}/>
    <div className="credit-fixture-wallet" aria-live="polite">시험 잔액 {s.wallet?.available??'—'} 크레딧 · 임시 보류 {s.wallet?.held??'—'} 크레딧 · 확정 {s.wallet?.spent??'—'} 크레딧</div>
    <label>개발 시험 결과<Select ariaLabel="개발 시험 결과" items={[{value:'success',label:'완료'},{value:'failed',label:'실패·임시 보류 해제'},{value:'unknown',label:'unknown·임시 보류 유지'}]}
      value={s.outcome} onChange={outcome=>change({outcome})}/></label>
    <p>{s.pricingLabel}을 확인하는 로컬 시험입니다. 잔액과 결과는 mock이며 실제 결제·생성은 없습니다.</p>
  </aside>;
}
