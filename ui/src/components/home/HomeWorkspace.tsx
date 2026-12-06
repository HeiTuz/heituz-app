import { useI18n } from "../../i18n";
import { useAppStore } from "../../store/useAppStore";
import { PresetsScreen } from "../presets/PresetsScreen";
import { HomeHero } from "./HomeHero";
import "../../styles/home-workspace.css";
import "../../styles/studio-home.css";
import "../../styles/home-cards.css";
import "../../styles/ui-home.css";

export function HomeWorkspace({ onStart }: { onStart: () => void }) {
  const { t } = useI18n();
  const homeView = useAppStore((state) => state.homeView);

  return (
    <section className="home-workspace" aria-label={t("nav.home")}>
      <div className="home-workspace__inner">
        {homeView === "presets" ? <PresetsScreen /> : <HomeHero onStart={onStart} />}
      </div>
    </section>
  );
}
