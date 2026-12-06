import { Fragment, useState } from "react";
import { useI18n } from "../../../i18n";
import {
  CALIBRATION_PRIMARIES,
  GRADE_ZONES,
  HSL_BANDS,
  SELECTIVE_CHANNELS,
  isCalibrationNeutral,
  isGradingNeutral,
  isHslNeutral,
  isSelectiveNeutral,
  isToningNeutral,
  makeDefaultGrade,
  type CalibrationPrimary,
  type GradeParams,
  type GradeZone,
  type HslBand,
  type SelectiveChannel,
  type SelectiveMode,
} from "../../../lib/retouch/gradeRecipe";
import { gradeLabels } from "../../../i18n/retouchGrade";
import { RetouchKeySlider } from "./RetouchKeySlider";
import { RetouchSection } from "./RetouchSection";
import { RetouchSlider } from "./RetouchSlider";
import type { RetouchController } from "./useCanvasRetouch";
import { GRADE_SECTION_ORDER, type RetouchGradeSection } from "./retouchPanelModel";

type SectionId = "hsl" | "grading" | "selective" | "calibration" | "toning";
const MODES: readonly SelectiveMode[] = ["relative", "absolute"];

export function RetouchGradeTab({ retouch, sections = GRADE_SECTION_ORDER }: { retouch: RetouchController; sections?: readonly RetouchGradeSection[] }) {
  const { locale } = useI18n();
  const L = gradeLabels(locale);
  const { recipe, setRecipe, applying, gradeRange, setGradeRange } = retouch;
  const grade = recipe.grade;
  const [opened, setOpened] = useState<Partial<Record<SectionId, boolean>>>({ hsl: true });
  const [band, setBand] = useState<HslBand>("red");
  const [zone, setZone] = useState<GradeZone>("global");
  const [channel, setChannel] = useState<SelectiveChannel>("red");
  const [primary, setPrimary] = useState<CalibrationPrimary>("red");

  const update = (change: (g: GradeParams) => GradeParams) => setRecipe((current) => ({ ...current, grade: change(current.grade) }));
  const resetPart = (part: keyof GradeParams) => update((g) => ({ ...g, [part]: makeDefaultGrade()[part] }));
  const resetToning = () => update((g) => ({ ...g, toning: makeDefaultGrade().toning }));
  const toggle = (id: SectionId) => setOpened((current) => ({ ...current, [id]: !current[id] }));
  const section = (id: SectionId, active: boolean, reset: () => void, children: React.ReactNode) => (
    <RetouchSection
      title={L.sections[id]}
      open={Boolean(opened[id])}
      active={active}
      disabled={applying}
      resetLabel={L.reset.replace("{group}", L.sections[id])}
      onToggle={() => toggle(id)}
      onReset={reset}
    >
      {children}
    </RetouchSection>
  );
  const chips = <K extends string>(label: string, keys: readonly K[], names: Record<K, string>, current: K, pick: (key: K) => void, dirty: (key: K) => boolean) => (
    <div className="canvas-retouch__channels" role="group" aria-label={label}>
      {keys.map((key) => (
        <button key={key} type="button" className={"canvas-retouch__chip" + (current === key ? " canvas-retouch__chip--active" : "")}
          aria-pressed={current === key} onClick={() => pick(key)}
        >{names[key]}{dirty(key) ? " •" : ""}</button>
      ))}
    </div>
  );

  const hsl = grade.hsl[band];
  const patchHsl = (patch: Partial<typeof hsl>) => update((g) => ({ ...g, hsl: { ...g.hsl, [band]: { ...g.hsl[band], ...patch } } }));
  const pickBand = (next: HslBand) => {
    setBand(next);
    if (gradeRange != null) setGradeRange(next);
  };
  const rangeOn = gradeRange === band;

  const zoneGrade = grade.grading[zone];
  const patchZone = (patch: Partial<typeof zoneGrade>) => update((g) => ({ ...g, grading: { ...g.grading, [zone]: { ...g.grading[zone], ...patch } } }));
  const patchGrading = (patch: Partial<Pick<GradeParams["grading"], "balance" | "blending">>) => update((g) => ({ ...g, grading: { ...g.grading, ...patch } }));

  const cmyk = grade.selective.channels[channel];
  const patchCmyk = (patch: Partial<typeof cmyk>) =>
    update((g) => ({ ...g, selective: { ...g.selective, channels: { ...g.selective.channels, [channel]: { ...g.selective.channels[channel], ...patch } } } }));

  const cal = grade.calibration[primary];
  const patchCal = (patch: Partial<typeof cal>) => update((g) => ({ ...g, calibration: { ...g.calibration, [primary]: { ...g.calibration[primary], ...patch } } }));

  const tn = grade.toning;
  const patchSplit = (patch: Partial<typeof tn.split>) => update((g) => ({ ...g, toning: { ...g.toning, split: { ...g.toning.split, ...patch } } }));
  const patchMono = (patch: Partial<typeof tn.mono>) => update((g) => ({ ...g, toning: { ...g.toning, mono: { ...g.toning.mono, ...patch } } }));

  const signed = (label: string, value: number, onChange: (v: number) => void) => (
    <RetouchSlider label={label} min={-100} max={100} step={1} value={value} disabled={applying} onChange={onChange} />
  );
  const hue = (label: string, value: number, onChange: (v: number) => void) => (
    <RetouchKeySlider label={label} min={0} max={360} value={value} disabled={applying} onChange={onChange} />
  );
  const unsigned = (label: string, value: number, onChange: (v: number) => void, neutral = 0) => (
    <RetouchSlider label={label} min={0} max={100} step={1} neutral={neutral} value={value} disabled={applying} onChange={onChange} />
  );

  const sectionNodes: Record<SectionId, React.ReactNode> = {
    hsl: section("hsl", !isHslNeutral(grade), () => resetPart("hsl"), (
        <>
          {chips(L.hsl.band, HSL_BANDS, L.bands, band, pickBand, (b) => { const a = grade.hsl[b]; return a.hue !== 0 || a.sat !== 0 || a.lum !== 0; })}
          {setGradeRange ? (
            <>
              <button type="button" className={"canvas-retouch__chip" + (rangeOn ? " canvas-retouch__chip--active" : "")}
                aria-pressed={rangeOn} disabled={applying} onClick={() => setGradeRange(rangeOn ? null : band)}
              >{L.hsl.showRange}</button>
              {rangeOn ? <p className="canvas-retouch__hint">{L.hsl.showRangeHint}</p> : null}
            </>
          ) : null}
          {signed(L.hsl.hue, hsl.hue, (v) => patchHsl({ hue: v }))}
          {signed(L.hsl.sat, hsl.sat, (v) => patchHsl({ sat: v }))}
          {signed(L.hsl.lum, hsl.lum, (v) => patchHsl({ lum: v }))}
        </>
      )),
    grading: section("grading", !isGradingNeutral(grade) || grade.grading.balance !== 0, () => resetPart("grading"), (
        <>
          {chips(L.grading.zone, GRADE_ZONES, L.zones, zone, setZone, (z) => grade.grading[z].sat !== 0 || grade.grading[z].luma !== 0)}
          {hue(L.grading.hue, zoneGrade.hue, (v) => patchZone({ hue: v }))}
          {unsigned(L.grading.sat, zoneGrade.sat, (v) => patchZone({ sat: v }))}
          {signed(L.grading.luma, zoneGrade.luma, (v) => patchZone({ luma: v }))}
          {signed(L.grading.balance, grade.grading.balance, (v) => patchGrading({ balance: v }))}
          {unsigned(L.grading.blending, grade.grading.blending, (v) => patchGrading({ blending: v }), 50)}
        </>
      )),
    selective: section("selective", !isSelectiveNeutral(grade), () => resetPart("selective"), (
        <>
          {chips(L.selective.channel, SELECTIVE_CHANNELS, L.channels, channel, setChannel, (c) => { const a = grade.selective.channels[c]; return a.c !== 0 || a.m !== 0 || a.y !== 0 || a.k !== 0; })}
          {chips(L.selective.mode, MODES, L.modes, grade.selective.mode, (mode) => update((g) => ({ ...g, selective: { ...g.selective, mode } })), () => false)}
          {signed(L.selective.c, cmyk.c, (v) => patchCmyk({ c: v }))}
          {signed(L.selective.m, cmyk.m, (v) => patchCmyk({ m: v }))}
          {signed(L.selective.y, cmyk.y, (v) => patchCmyk({ y: v }))}
          {signed(L.selective.k, cmyk.k, (v) => patchCmyk({ k: v }))}
        </>
      )),
    calibration: section("calibration", !isCalibrationNeutral(grade), () => resetPart("calibration"), (
        <>
          {chips(L.calibration.primary, CALIBRATION_PRIMARIES, L.primaries, primary, setPrimary, (p) => grade.calibration[p].hue !== 0 || grade.calibration[p].sat !== 0)}
          {signed(L.calibration.hue, cal.hue, (v) => patchCal({ hue: v }))}
          {signed(L.calibration.sat, cal.sat, (v) => patchCal({ sat: v }))}
        </>
      )),
    toning: section("toning", !isToningNeutral(grade) || tn.split.balance !== 0, resetToning, (
        <>
          <h3 className="canvas-retouch__heading">{L.toning.split}</h3>
          {hue(L.toning.highlightHue, tn.split.highlightHue, (v) => patchSplit({ highlightHue: v }))}
          {unsigned(L.toning.highlightSat, tn.split.highlightSat, (v) => patchSplit({ highlightSat: v }))}
          {hue(L.toning.shadowHue, tn.split.shadowHue, (v) => patchSplit({ shadowHue: v }))}
          {unsigned(L.toning.shadowSat, tn.split.shadowSat, (v) => patchSplit({ shadowSat: v }))}
          {signed(L.toning.balance, tn.split.balance, (v) => patchSplit({ balance: v }))}
          <h3 className="canvas-retouch__heading">{L.toning.mono}</h3>
          {unsigned(L.toning.amount, tn.mono.amount, (v) => patchMono({ amount: v }))}
          {hue(L.toning.hue, tn.mono.hue, (v) => patchMono({ hue: v }))}
          {unsigned(L.toning.sat, tn.mono.sat, (v) => patchMono({ sat: v }), 50)}
          <h3 className="canvas-retouch__heading">{L.toning.bleach}</h3>
          {unsigned(L.toning.amount, tn.bleach.amount, (v) => update((g) => ({ ...g, toning: { ...g.toning, bleach: { amount: v } } })))}
        </>
      )),
  };
  return <>{sections.map((id) => <Fragment key={id}>{sectionNodes[id]}</Fragment>)}</>;
}

