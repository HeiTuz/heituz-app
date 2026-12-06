import { useId } from "react";
import { useI18n } from "../../i18n";
import { kakaotalkLabels } from "../../i18n/kakaotalk";
import { useKakaotalk } from "../../hooks/useKakaotalk";
import { DesktopRow } from "./DesktopSettingsRows";
import { Button, Select, StatusNote } from "../ui";
import { StatusChip } from "./StatusChip";

type Model = ReturnType<typeof useKakaotalk>;
type Labels = ReturnType<typeof kakaotalkLabels>;

function ChatControls({ model, words }: { model: Model; words: Labels }) {
  const id = useId();
  return <>
    <Button variant="secondary" size="md" className="settings-btn" disabled={model.busy} onClick={() => void model.loadChats()}>{words.rooms}</Button>
    {model.chats?.length === 0 ? <p role="status">{words.empty}</p> : null}
    {model.chats && model.chats.length > 0 ? <>
      <label htmlFor={id}>{words.room}</label>
      <Select id={id} className="desktop-settings__input" value={model.selected} disabled={model.busy} onChange={model.setSelected}
        items={[{ value: "", label: words.choose }, ...model.chats.map((chat) => ({ value: chat.id, label: chat.name || chat.id }))]} />
      <p>{words.consent}</p>
      <Button variant="primary" size="md" className="settings-btn" disabled={model.busy || !model.selected}
        onClick={() => void model.connect()}>{words.connect}</Button>
    </> : null}
  </>;
}

export function KakaotalkSettings() {
  const { locale } = useI18n();
  const words = kakaotalkLabels(locale);
  const model = useKakaotalk();
  const state = model.connection?.status;
  const needsSetup = state === "not-installed" || state === "not-authenticated";
  const connected = state === "connected" && model.connection?.enabled;
  return <DesktopRow title={words.title} hint={words.hint} note={words.account}>
    <div className="kakaotalk-settings">
      <div className="desktop-settings__actions">
        <StatusChip tone={model.failed || state === "error" ? "error" : connected ? "done" : state ? "info" : "progress"}
          label={model.failed ? words.state.error : state ? words.state[state] : words.checking} data={{ "data-testid": "kakaotalk-status" }} />
        <Button variant="secondary" size="md" className="settings-btn" disabled={model.busy} onClick={() => void model.refresh()}>{words.refresh}</Button>
      </div>
      {model.failed || state === "error" ? <StatusNote tone="error">{words.failed}</StatusNote> : null}
      {needsSetup ? <div className="kakaotalk-settings__setup">
        <p>{words.setup}</p>
        {state === "not-installed" ? <code>npm install -g agent-messenger</code> : null}
        <code>agent-kakaotalk auth login</code>
        <a href="https://agent-messenger.dev/docs/cli/kakaotalk" target="_blank" rel="noreferrer">{words.docs}</a>
      </div> : null}
      {connected ? <>
        <p>{words.activeRoom}: {model.chats?.find((chat) => chat.id === model.connection?.chatId)?.name || model.connection?.chatId}</p>
        <p>{words.usage} <code>{words.example}</code></p>
        <Button variant="secondary" size="md" className="settings-btn" disabled={model.busy} onClick={() => void model.disconnect()}>{words.disconnect}</Button>
      </> : null}
      {state && !needsSetup && !connected ? <>
        <p>{words.roomHelp}</p><ChatControls model={model} words={words} />
      </> : null}
    </div>
  </DesktopRow>;
}
