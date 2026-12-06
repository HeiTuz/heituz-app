import { useI18n } from "../../../i18n";
import {
  midPosition,
  moveInputHandle,
  moveOutputHandle,
  type InputHandle,
  type OutputHandle,
} from "../../../lib/retouch/levelsHandles";
import {
  GAMMA_MAX,
  GAMMA_MIN,
  MIN_LEVEL_GAP,
  withLevels,
  type LevelsChannel,
  type LevelsParams,
} from "../../../lib/retouch/recipe";
import { CLIP_HIGHLIGHTS, CLIP_OFF, CLIP_SHADOWS } from "../../../lib/retouch/renderer";
import { HandleTrack, type TrackHandle } from "./HandleTrack";
import { HistogramView } from "./HistogramView";
import { NumField } from "./NumField";
import { EyedropperIcon } from "./RetouchIcons";
import type { RetouchController } from "./useCanvasRetouch";

const CHANNELS: readonly LevelsChannel[] = ["rgb", "r", "g", "b"];
const to255 = (value: number): number => value * 255;
const rounded = (value: number): string => String(Math.round(to255(value)));

/** Channel chips with the two eyedroppers at the end of the same row; the row stays put while the body scrolls. */
function ChannelRow({ retouch }: { retouch: RetouchController }) {
  const { t } = useI18n();
  const { pickMode, setPickMode } = retouch;
  const labels: Record<LevelsChannel, string> = {
    rgb: t("canvas.retouch.channelRgb"),
    r: t("canvas.retouch.channelR"),
    g: t("canvas.retouch.channelG"),
    b: t("canvas.retouch.channelB"),
  };
  const pickers = [
    { mode: "black" as const, label: t("canvas.retouch.pickBlack"), swatch: "" },
    { mode: "white" as const, label: t("canvas.retouch.pickWhite"), swatch: " canvas-retouch__swatch--white" },
  ];
  return (
    <div className="canvas-retouch__channels canvas-retouch__channels--sticky" role="group" aria-label={t("canvas.retouch.channel")}>
      {CHANNELS.map((channel) => (
        <button
          key={channel}
          type="button"
          className="canvas-retouch__chip"
          data-channel={channel}
          aria-pressed={retouch.levelsChannel === channel}
          onClick={() => retouch.setLevelsChannel(channel)}
        >
          {labels[channel]}
        </button>
      ))}
      <span className="canvas-retouch__pickers">
        {pickers.map(({ mode, label, swatch }) => (
          <button
            key={mode}
            type="button"
            className={`canvas-retouch__chip${pickMode === mode ? " canvas-retouch__chip--active" : ""}`}
            aria-pressed={pickMode === mode}
            aria-label={label}
            title={label}
            onClick={() => setPickMode(pickMode === mode ? null : mode)}
          >
            <EyedropperIcon />
            <span className={`canvas-retouch__swatch${swatch}`} aria-hidden="true" />
          </button>
        ))}
      </span>
    </div>
  );
}

function ClipControls({ retouch }: { retouch: RetouchController }) {
  const { t } = useI18n();
  const options = [
    { value: CLIP_OFF, label: t("canvas.retouch.clipOff") },
    { value: CLIP_SHADOWS, label: t("canvas.retouch.clipShadows") },
    { value: CLIP_HIGHLIGHTS, label: t("canvas.retouch.clipHighlights") },
  ];
  return (
    <div className="canvas-retouch__row" title={t("canvas.retouch.clipHint")}>
      <h3 className="canvas-retouch__heading">{t("canvas.retouch.clipLabel")}</h3>
      <div className="canvas-retouch__channels" role="group" aria-label={t("canvas.retouch.clipLabel")}>
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            className="canvas-retouch__chip"
            aria-pressed={retouch.clipToggle === option.value}
            onClick={() => retouch.setClipToggle(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

interface SectionProps {
  retouch: RetouchController;
  levels: LevelsParams;
  patch: (next: Partial<LevelsParams>) => void;
}

function Tracks({ retouch, levels, patch }: SectionProps) {
  const { t } = useI18n();
  const { applying, setClipDrag } = retouch;
  const input: TrackHandle[] = [
    { id: "black", label: t("canvas.retouch.inBlack"), position: levels.inBlack, kind: "black", valueText: rounded(levels.inBlack) },
    { id: "mid", label: t("canvas.retouch.gamma"), position: midPosition(levels), kind: "mid", valueText: levels.gamma.toFixed(2) },
    { id: "white", label: t("canvas.retouch.inWhite"), position: levels.inWhite, kind: "white", valueText: rounded(levels.inWhite) },
  ];
  const output: TrackHandle[] = [
    { id: "outBlack", label: t("canvas.retouch.outBlack"), position: levels.outBlack, kind: "black", valueText: rounded(levels.outBlack) },
    { id: "outWhite", label: t("canvas.retouch.outWhite"), position: levels.outWhite, kind: "white", valueText: rounded(levels.outWhite) },
  ];
  const grab = (id: string, altKey: boolean) => {
    if (altKey && id === "black") setClipDrag(CLIP_SHADOWS);
    if (altKey && id === "white") setClipDrag(CLIP_HIGHLIGHTS);
  };
  return (
    <div className="canvas-retouch__levels-graph">
      <div role="group" aria-label={t("canvas.retouch.levelsOutput")} title={t("canvas.retouch.levelsOutput")}>
        <HandleTrack handles={output} direction="down" disabled={applying}
          onMove={(id, position) => patch(moveOutputHandle(levels, id as OutputHandle, position))} />
      </div>
      <HistogramView histogram={retouch.histogram} channel={retouch.levelsChannel} label={t("canvas.retouch.histogramAria")} />
      <div role="group" aria-label={t("canvas.retouch.levelsInput")} title={t("canvas.retouch.levelsInput")}>
        <HandleTrack
          handles={input}
          disabled={applying}
          onMove={(id, position) => patch(moveInputHandle(levels, id as InputHandle, position))}
          onGrab={grab}
          onRelease={() => setClipDrag(null)}
        />
      </div>
    </div>
  );
}

/** Input and output values in one row of five boxes. */
function Fields({ retouch, levels, patch }: SectionProps) {
  const { t } = useI18n();
  const off = retouch.applying;
  return (
    <div className="canvas-retouch__fields canvas-retouch__fields--five">
      <NumField label={t("canvas.retouch.inBlack")} value={to255(levels.inBlack)} min={0} max={Math.floor(to255(levels.inWhite - MIN_LEVEL_GAP))} step={1} disabled={off} onCommit={(v) => patch({ inBlack: v / 255 })} />
      <NumField label={t("canvas.retouch.gamma")} value={levels.gamma} min={GAMMA_MIN} max={GAMMA_MAX} step={0.01} digits={2} disabled={off} onCommit={(v) => patch({ gamma: v })} />
      <NumField label={t("canvas.retouch.inWhite")} value={to255(levels.inWhite)} min={Math.ceil(to255(levels.inBlack + MIN_LEVEL_GAP))} max={255} step={1} disabled={off} onCommit={(v) => patch({ inWhite: v / 255 })} />
      <NumField label={t("canvas.retouch.outBlack")} value={to255(levels.outBlack)} min={0} max={Math.floor(to255(levels.outWhite - MIN_LEVEL_GAP))} step={1} disabled={off} onCommit={(v) => patch({ outBlack: v / 255 })} />
      <NumField label={t("canvas.retouch.outWhite")} value={to255(levels.outWhite)} min={Math.ceil(to255(levels.outBlack + MIN_LEVEL_GAP))} max={255} step={1} disabled={off} onCommit={(v) => patch({ outWhite: v / 255 })} />
    </div>
  );
}

export function RetouchLevelsTab({ retouch }: { retouch: RetouchController }) {
  const { t } = useI18n();
  const { recipe, setRecipe, levelsChannel, pickMode } = retouch;
  const levels = recipe.levels[levelsChannel];
  const patch = (next: Partial<LevelsParams>) => setRecipe((current) => withLevels(current, levelsChannel, next));
  const picking = pickMode === "black" || pickMode === "white";
  return (
    <>
      <div className="canvas-retouch__section">
        <ChannelRow retouch={retouch} />
        <Tracks retouch={retouch} levels={levels} patch={patch} />
      </div>
      <div className="canvas-retouch__section">
        <Fields retouch={retouch} levels={levels} patch={patch} />
        {picking ? <p className="canvas-retouch__hint">{t("canvas.retouch.pickHint")}</p> : null}
        <ClipControls retouch={retouch} />
      </div>
    </>
  );
}
