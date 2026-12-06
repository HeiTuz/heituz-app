import { useState } from "react";
import { useAppStore } from "../store/useAppStore";
import { useI18n } from "../i18n";
import { PhosphorIcon } from "./icons/PhosphorIcon";
import { Button, IconButton, TextArea, TextInput } from "./ui";

export function SavePromptPopover({
  text: initialText,
  mode,
  onClose,
}: {
  text: string;
  mode?: "auto" | "direct" | null;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const savePromptToLibrary = useAppStore((s) => s.savePromptToLibrary);
  const [name, setName] = useState(initialText.slice(0, 30));
  const [promptText, setPromptText] = useState(initialText);
  const [tags, setTags] = useState("");
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    if (!promptText.trim()) return;
    setSaving(true);
    try {
      await savePromptToLibrary({
        name: name.trim() || promptText.slice(0, 30),
        text: promptText.trim(),
        tags: tags.split(",").map((t) => t.trim()).filter(Boolean),
        mode: mode || undefined,
      });
      onClose();
    } catch {
      // The store reports the error; retain the inputs for another attempt.
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="save-prompt-popover" onClick={(e) => e.stopPropagation()}>
      <div className="save-prompt-popover__header">
        <span>{t("promptLibrary.saveTitle")}</span>
        <IconButton className="save-prompt-popover__close" size="sm" label={t("common.close")} icon={<PhosphorIcon name="x" size={14} />} onClick={onClose} />
      </div>
      <div className="save-prompt-popover__body">
        <TextInput label={t("promptLibrary.name")} value={name} onChange={(e) => setName(e.target.value)} placeholder={promptText.slice(0, 30)} />
        <TextArea label={t("promptLibrary.content")} value={promptText} onChange={(e) => setPromptText(e.target.value)}
          placeholder={t("common.enterPrompt")} rows={4} autoFocus />
        <TextInput label={t("promptLibrary.tags")} value={tags} onChange={(e) => setTags(e.target.value)} placeholder={t("polish.tagsPlaceholder")} />
      </div>
      <div className="save-prompt-popover__footer">
        <Button variant="primary" onClick={() => void handleSave()} disabled={saving || !promptText.trim()} isLoading={saving} className="save-prompt-popover__save">
          {saving ? t("common.saving") : t("promptLibrary.save")}
        </Button>
      </div>
    </div>
  );
}
