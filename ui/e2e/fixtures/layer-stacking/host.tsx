import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { initTheme } from "../../../src/hooks/useTheme";
import AstryxProvider from "../../../src/theme/AstryxProvider";
import { useAppStore } from "../../../src/store/useAppStore";
import { ApiDisabledModal } from "../../../src/components/ApiDisabledModal";
import { CustomSizeConfirmModal } from "../../../src/components/CustomSizeConfirmModal";
import { GenerationLogDetailModal } from "../../../src/components/GenerationLogDetailModal";
import { Button, ConfirmDialog, InfoTip, Menu, Modal, useAnyModalOpen, useToast } from "../../../src/components/ui";

/**
 * The host page of ui-layer-stacking.spec.ts: the layers a dialog stands among, as the app builds them, on a page of their own. The app has no
 * screen that puts a menu, a confirmation and a second dialog in one dialog, so the page does it with the real primitives and the real dialogs
 * that moved onto them. What a button does is written to `window.__log`, which the spec reads.
 */
declare global { interface Window { __log: string[]; __store: typeof useAppStore; __answer: () => void } }
const log = (text: string) => { (window.__log ??= []).push(text); };

const ENTRY = {
  id: "log-1", requestId: "req-1", prompt: "비 오는 골목", requested: 4, succeeded: 3, createdAt: 1_700_000_000_000, error: null, errorMessage: null,
} as unknown as Parameters<typeof GenerationLogDetailModal>[0]["entry"];

function Host() {
  const toast = useToast();
  const any = useAnyModalOpen();
  const [a, setA] = useState(false);
  const [b, setB] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [apiOpen, setApiOpen] = useState(false);
  return (
    <main style={{ padding: 16 }}>
      <output id="any" data-any={String(any)}>{String(any)}</output>
      <Button id="open-a" onClick={() => setA(true)}>모달 A 열기</Button>
      <Button id="open-api" onClick={() => setApiOpen(true)}>API 꺼짐 대화상자</Button>
      <Button id="open-size" onClick={() => useAppStore.setState({ customSizeConfirm: { requestedW: 1000, requestedH: 1000, adjustedW: 1024, adjustedH: 1024, reasons: ["snap"], continuation: { kind: "classic" } } })}>크기 확인</Button>
      <Modal open={a} labelledBy="a-title" onClose={(reason) => { log(`a.onClose(${reason})`); setA(false); }}>
        <h2 id="a-title">모달 A</h2>
        <input id="a-input" aria-label="입력" />
        <Button id="a-toast" onClick={() => toast({ message: "저장했어요", sticky: true, id: "t1", cta: { label: "되돌리기", onClick: () => log("toast-cta") } })}>토스트</Button>
        <Menu
          renderTrigger={(props) => <Button {...props} id="a-menu">메뉴</Button>}
          items={[{ id: "dup", label: "복제", onSelect: () => log("menu:dup") }, { id: "b", label: "두 번째 모달", onSelect: () => setB(true) }]}
        />
        <Button id="a-hint" title="힌트 문장">힌트 버튼</Button>
        <InfoTip label="대상">도움말 문구입니다</InfoTip>
        <Button id="a-confirm" onClick={() => setConfirm(true)}>확인창</Button>
        <Button id="a-modal-b" onClick={() => setB(true)}>두 번째 모달</Button>
        <Button id="a-log" onClick={() => setLogOpen(true)}>요청 기록</Button>
        <Button id="a-close" onClick={() => setA(false)}>닫기</Button>
      </Modal>
      <Modal open={b} labelledBy="b-title" onClose={(reason) => { log(`b.onClose(${reason})`); setB(false); }}>
        <h2 id="b-title">모달 B</h2>
        <Button id="b-inner">안쪽</Button>
      </Modal>
      <ConfirmDialog open={confirm} title="지울까요?" body="되돌릴 수 없어요" confirmLabel="지우기" cancelLabel="그만두기" destructive
        onConfirm={() => { log("confirm.onConfirm"); setConfirm(false); }} onCancel={() => { log("confirm.onCancel"); setConfirm(false); }} />
      {logOpen ? <GenerationLogDetailModal entry={ENTRY} onClose={() => setLogOpen(false)} onCopyPrompt={() => log("log.copy")} /> : null}
      <ApiDisabledModal open={apiOpen} providerLabel="GPT API" reason="개발용 경로예요" hint="제품에서는 쓰지 않아요" onClose={() => setApiOpen(false)} />
      <CustomSizeConfirmModal />
    </main>
  );
}

// The host is a corner of the page the app is already drawing on: the app's stylesheet and theme are on that page, and this script adds only its own root.
initTheme();
window.__store = useAppStore;
const container = document.createElement("div");
container.id = "layer-host";
container.style.cssText = "position:fixed;left:0;top:0;z-index:2147483000;padding:8px;background:Canvas;color:CanvasText";
document.body.append(container);
// A second React root in the app's page: its generated ids (aria-labelledby, aria-controls) get their own prefix, or they meet the same ids of the app's own tree.
createRoot(container, { identifierPrefix: "layer-host-" }).render(<StrictMode><AstryxProvider><Host /></AstryxProvider></StrictMode>);
