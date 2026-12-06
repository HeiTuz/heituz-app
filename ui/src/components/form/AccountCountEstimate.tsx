import { useAppStore } from "../../store/useAppStore";
import { accountCountModel } from "../../lib/accountCountConsent";
import { AccountCountText } from "./AccountCountText";

export function AccountCountEstimate() {
  const state = useAppStore((state) => state), model = accountCountModel(state);
  return model && model.count >= 2 ? <div className="option-help"><AccountCountText model={model} /></div> : null;
}
