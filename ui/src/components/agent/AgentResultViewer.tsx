import type { ComponentProps } from "react";
import { useI18n } from "../../i18n";
import { IconButton, Modal } from "../ui";
import { CloseIcon } from "./AgentIcons";
import { AgentStagePane } from "./AgentStagePane";

type Props = Omit<ComponentProps<typeof AgentStagePane>, "headerAction" | "paged"> & {
  open: boolean;
  onClose: () => void;
};

/**
 * Where there is no room for the result area beside the conversation (a phone, a narrow window), pressing a result opens
 * it here, in a dialog: the same preview, actions and results, leafed through by swiping or by the buttons at
 * the sides of the preview. Mounted only while open; Escape and a press outside close it.
 */
export function AgentResultViewer({ open, onClose, ...stage }: Props) {
  const { t } = useI18n();
  return (
    <Modal open={open} label={t("agent.resultPane")} size="xl" purpose="info" padding={0} className="agent-result-modal" onClose={() => onClose()}>
      <div className="agent-result-viewer">
        <AgentStagePane
          {...stage}
          paged
          // No hint on the close button: a dialog's first focus lands on it for a moment, and a hint that opened then would take the first Escape.
          headerAction={<IconButton variant="ghost" label={t("agent.closeImage")} icon={<CloseIcon size={17} />} onClick={onClose} />}
        />
      </div>
    </Modal>
  );
}
