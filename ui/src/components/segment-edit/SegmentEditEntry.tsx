import { Button } from "../ui";
import { openSegmentEditDialog } from "./segmentEditHost";
import { useSegmentEditText } from "./useSegmentEditText";
import "../../styles/segment-edit.css";

/** The "partial edit" button of a segments panel; it opens the dialog for the picture the panel belongs to. */
export function SegmentEditEntry({ filename }: { readonly filename: string }) {
  const tr = useSegmentEditText();
  return <Button size="sm" className="segment-edit__open" aria-haspopup="dialog" onClick={() => openSegmentEditDialog(filename)}>{tr("open")}</Button>;
}
