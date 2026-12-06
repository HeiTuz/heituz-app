import { useEffect } from 'react';
import { Canvas } from '../Canvas';
import { PromptComposer } from '../PromptComposer';
import { GenerateButton } from '../GenerateButton';
import { BrandMark } from '../BrandMark';
import { Toast } from '../Toast';
import { useAppStore } from '../../store/useAppStore';
import { useCreditFixtureStore } from '../../store/creditFixtureStore';
import { CreditFixtureControls, CreditFixtureModels } from './CreditFixtureControls';
import { useCreditFixtureInput } from './CreditFixtureGenerateButton';
import '../../styles/credit-fixture.css';
export default function CreditFixtureWorkspace() {
  const input=useCreditFixtureInput();
  useEffect(()=>{useAppStore.setState({uiMode:'classic',currentImage:null});void useCreditFixtureStore.getState().initialize();},[]);
  return <><div className="credit-fixture-banner">개발 전용 고객 흐름 · 잠정 가격 · 시험 잔액 · 실제 생성/결제 없음</div>
    <div className="app credit-fixture">
      <aside className="sidebar"><div className="sidebar__scroll"><div className="sidebar__header"><BrandMark/><h1>이미지 만들기</h1></div>
        <CreditFixtureModels/>
        <PromptComposer textOnly onGenerate={()=>void useCreditFixtureStore.getState().execute(input)}/>
        <GenerateButton fixture/>
      </div></aside>
      <Canvas/><CreditFixtureControls/>
    </div><Toast/></>;
}
