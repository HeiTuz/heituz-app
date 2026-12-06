import { useState } from "react";
import { ScrollView, StyleSheet, Text, View, useWindowDimensions, Image } from "react-native";
import { Banner, Button, Screen, SectionTitle, SegmentedControl } from "./shell";
import { SheetFaceThumb } from "./SheetFaceThumb";
import type { FaceProfile } from "./cloudFaceJournal";
import { toImageUri } from "./firstFlow";
import { useLocale, type LocaleContextValue } from "./i18n";
import { Icon } from "./icons";
import { ArtworkReveal, AtelierCanvasEffect, SpringPressable, ThinkingOrb } from "./motion";
import { fontSize, radius, space, touchMin, useAppLayout, usePalette, useTightLayout } from "./theme";
import { StudioCard } from "./visuals";
import { shouldWatermark, MOBILE_STYLE_RATIOS, type TrialPayment, type TrialRatio } from "./trialCloud";
import { styleQuote } from "./styleQuote";
import { generationText } from "./trialGeneration";
import { FeedCover } from "./StyleFeed";
import { isRemoteCloud } from "./localCloud";
import type { FeedCard } from "./presetFeedCore";
import {
  faceOnlyReference, framingOfStyle, resolveStyleFraming, styleReference, untaggedFraming,
  type StyleFraming, type StyleReference, type FrameSource,
} from "./styleFraming";

type Props = {
  localFooter?: React.ReactNode;
  localSource?: React.ReactNode;
  localSheet?: string;
  localSheetIsBody?: boolean;
  profiles?: ReadonlyArray<FaceProfile>;
  activeProfileId?: string | null;
  onSelectProfile?: (profileId: string) => void;
  onAddProfile?: () => void;
  pickError?: string | null;
  style: FeedCard;
  inputPath: string | null;
  ratio: TrialRatio;
  setRatio: (ratio: TrialRatio) => void;
  signedIn: boolean;
  subscribed: boolean;
  outputError: string | null;
  balance: number;
  daily: boolean;
  price: number;
  onGo: (payment: TrialPayment, referencePath?: string) => void;
  onBack: () => void;
  onPick: () => void;
  onFace: () => void;
  framing?: StyleFraming | null;
  onFramingChange?: (framing: StyleFraming) => void;
  source?: FrameSource;
  onSourceChange?: (source: FrameSource) => void;
  faceSheet?: string | null;
  bodySheet?: string | null;
  bodyPending?: boolean;
  onBody?: () => void;
  pending: boolean;
  generating?: boolean;
  elapsedSeconds: number;
  waitHint: string;
};

const trialFrames: ReadonlyArray<{ label: string; framing: StyleFraming }> = [
  { label: "태그 없음", framing: untaggedFraming },
  { label: "얼굴", framing: { framing: "portrait", people: 1 } },
  { label: "상반신", framing: { framing: "upper", people: 1 } },
  { label: "전신", framing: { framing: "full", people: 1 } },
  { label: "여러 사람", framing: { framing: "full", people: 2 } },
];

const ratios = MOBILE_STYLE_RATIOS.map((value) => ({ label: value, value }));

function ChoiceChips<Value extends string>(props: {
  options: ReadonlyArray<{ value: Value; label: string }>;
  value: Value;
  onChange: (value: Value) => void;
}) {
  const palette = usePalette();
  if (!useTightLayout()) return <SegmentedControl options={props.options} value={props.value} onChange={props.onChange} />;
  return <View style={styles.chips}>
    {props.options.map((option) => {
      const selected = option.value === props.value;
      return <SpringPressable key={option.value} scaleTo={0.95} containerStyle={styles.chipWrap} accessibilityRole="button" accessibilityLabel={option.label}
        accessibilityState={{ selected }} onPress={() => props.onChange(option.value)}
        style={[styles.chip, {
          backgroundColor: selected ? palette.accent : palette.surface,
          borderColor: selected ? palette.accent : palette.border,
        }]}>
        <Text style={[styles.chipText, { color: selected ? palette.onAccent : palette.textSecondary }]}>
          {option.label}
        </Text>
      </SpringPressable>;
    })}
  </View>;
}

/** 입력 사진 한 줄. 비율과 만들기 버튼이 한 화면에 함께 보이도록 작게 둔다. */
function InputPhoto({ path, onPick }: { path: string | null; onPick: () => void }) {
  const palette = usePalette();
  const { t } = useLocale();
  const tight = useTightLayout();
  return <SpringPressable scaleTo={0.98}
    accessibilityRole="button" accessibilityLabel={path ? t("detail.changePhoto") : t("detail.choosePhoto")}
    onPress={onPick} style={[styles.input, tight && styles.inputTight, {
      backgroundColor: palette.surface, borderColor: palette.border }]}>
    <View style={[styles.thumb, { backgroundColor: palette.surfaceStrong }]}>
      {path ? <Image source={{ uri: toImageUri(path) }} style={StyleSheet.absoluteFill} resizeMode="cover"
        accessibilityLabel={t("detail.inputPhoto")} /> : <Icon name="plus" color={palette.text} />}
    </View>
    <Text style={[styles.inputText, tight && styles.inputTextTight, { color: palette.text }]}>{path ? t("detail.photoSelected") : t("detail.photoPlaceholder")}</Text>
    <View style={styles.changeRow}>
      <Text style={[styles.change, { color: palette.text }]}>{path ? t("detail.changePhoto") : t("detail.choosePhoto")}</Text>
      <Icon name="caret-right" size={14} color={palette.textSecondary} />
    </View>
  </SpringPressable>;
}

function AiExpectationNote() {
  const palette = usePalette();
  const { t } = useLocale();
  return (
    <StudioCard style={styles.expectation}>
      <View style={styles.expectationIcon}>
        <Icon name="sparkles" size={16} color={palette.textSecondary} />
      </View>
      <Text style={[styles.expectationText, { color: palette.textSecondary }]}>
        {t("detail.aiNote")}
      </Text>
    </StudioCard>
  );
}

function localizeDecisionPrimary(primary: StyleReference["primary"], t: LocaleContextValue["t"]): string {
  if (primary === "pick-body") return t("quote.framingPickBody");
  if (primary === "wait") return t("quote.framingBodyPending");
  if (primary === "enroll") return t("detail.registerFace");
  if (primary === "pick-photo") return t("choice.title");
  return t("detail.generate");
}

function localizeQuoteLabel(
  props: Pick<Props, "pending" | "signedIn" | "daily" | "balance">,
  hasPhoto: boolean,
  price: number,
  t: LocaleContextValue["t"],
  formatNum: LocaleContextValue["formatNum"],
): string {
  if (props.pending) return t("quote.preparing");
  if (!hasPhoto) return t("choice.title");
  if (!props.signedIn) return t("detail.generate");
  if (price === 0 && props.daily) return t("quote.makeFree");
  if (price > props.balance) return t("quote.insufficientBtn", { credits: formatNum(price) });
  return t("quote.makeWithCredits", { credits: formatNum(price) });
}

function QuoteFooter(props: Props & { decision: StyleReference; sheets: { face: string | null; body: string | null };
  payment: TrialPayment; onPayment: (payment: TrialPayment) => void }) {
  const palette = usePalette();
  const { t, formatNum, locale } = useLocale();
  const { payment } = props;
  const hasPhoto = props.decision.kind === "photo" ? Boolean(props.inputPath) : Boolean(props.decision.path) || props.decision.primary === "wait";
  const { selectable, showQuote, price, charge } = styleQuote({ ...props, hasPhoto }, payment);
  const go = () => pressReference(props, charge);
  if (props.pending) {
    return <ThinkingOrb compact title={t("quote.makingElapsed", { sec: props.elapsedSeconds })} subtitle={generationText(props.waitHint, locale)} />;
  }
  const waitLabel = localizeDecisionPrimary(props.decision.primary, t);
  const primaryLabel = props.decision.primary === "make" || props.decision.primary === "pick-photo"
    ? localizeQuoteLabel(props, hasPhoto, price, t, formatNum)
    : waitLabel;
  return <>
    {showQuote && <Text style={[styles.quoteCaption, { color: palette.textSecondary }]}>
      {props.daily ? t("quote.dailyLeft") : t("quote.dailyUsed")}
    </Text>}
    {showQuote && shouldWatermark(props.subscribed, props.daily && charge === "included") &&
      <Text style={[styles.quoteCaption, { color: palette.textSecondary }]}>{t("quote.watermarkNote")}</Text>}
    {showQuote && selectable && <ChoiceChips value={payment} onChange={props.onPayment} options={[
      { label: t("quote.dailyOption"), value: "included" }, { label: t("quote.creditsOption"), value: "credits" },
    ]} />}
    {showQuote && <Text style={[styles.quoteBody, { color: palette.text }]}>{t("quote.costBalance", { price: formatNum(price), balance: formatNum(props.balance) })}</Text>}
    {props.outputError && <Banner tone="error" message={generationText(props.outputError, locale)} />}
    {props.decision.primary === "wait" && <Banner tone="info" message={waitLabel} />}
    {props.decision.faceOnly && <Button label={faceOnlyLabel(price, props.balance, t, formatNum)} kind="secondary" onPress={() => pressFaceOnly(props, charge)} />}
    <Button label={primaryLabel}
      icon={props.inputPath ? "sparkles" : "image"} kind="primary" disabled={props.pending || props.decision.primary === "wait"}
      onPress={go} />
  </>;
}

function StyleHero({ style, coverWidth, active }: { style: FeedCard; coverWidth: number; active: boolean }) {
  const palette = usePalette();
  return <>
    <View style={styles.titleBlock}>
      <Text style={[styles.eyebrow, { color: palette.textSecondary }]}>STYLE LOOKBOOK</Text>
      <Text accessibilityRole="header" style={[styles.styleTitle, { color: palette.text }]}>{style.title}</Text>
    </View>
    <ArtworkReveal style={[styles.photoWrap, { width: coverWidth }]}>
      <View style={[styles.photo, { borderColor: palette.border }]}>
        <FeedCover cover={style.cover} sheen />
        <AtelierCanvasEffect mode="image" active={active} />
      </View>
    </ArtworkReveal>
  </>;
}

export function StyleDetail(props: Props) {
  const { t } = useLocale();
  const { height } = useWindowDimensions();
  const coverWidth = Math.min(useAppLayout().contentMaxWidth - space.lg * 2, Math.round(height * 0.46 * 0.85));
  const [choice, setChoice] = useState<{ daily: boolean; payment: TrialPayment }>({ daily: props.daily, payment: "included" });
  const payment = choice.daily === props.daily ? choice.payment : "included";
  const [trialOverride, setTrialOverride] = useState<StyleFraming | null>(null);
  const styleFraming = framingOfStyle(props.style);
  const framing = resolveStyleFraming(props.style, props.framing ?? trialOverride);
  const source = props.source ?? "photo";
  const decision = styleReference({
    framing, source, inputPath: props.inputPath, faceSheet: props.faceSheet ?? null,
    bodySheet: props.bodySheet ?? null, bodyPending: props.bodyPending ?? false,
  });
  const showProfiles = Boolean(props.profiles?.length && (props.localSheet || (props.faceSheet && source === "face")));
  const portraitTitle = props.localSheet ? (props.localSheetIsBody ? t("detail.myFaceAndBody") : t("detail.myFace")) : t("detail.inputPhoto");
  return <Screen title={t("detail.title")} onBack={props.onBack}
    footer={props.localFooter ?? <QuoteFooter {...props} decision={decision} payment={payment}
      onPayment={(next) => setChoice({ daily: props.daily, payment: next })}
      sheets={{ face: props.faceSheet ?? null, body: props.bodySheet ?? null }} />}>
    <StyleHero style={props.style} coverWidth={coverWidth} active={Boolean(props.generating || props.pending)} />
    <AiExpectationNote />
    {(!props.localFooter || !isRemoteCloud) && (
      <Banner tone="info" message={props.localFooter ? "로컬 서버 시험 · 선택한 사진으로 예시 이미지를 만들어요." : t("detail.trialNote")} />
    )}
    {!props.localFooter && <TrialFraming styleFraming={styleFraming} framing={framing} onFraming={props.onFramingChange ?? setTrialOverride} />}
    {props.pickError ? <Banner tone="error" message={props.pickError} /> : null}
    <SectionTitle eyebrow="PORTRAIT">{portraitTitle}</SectionTitle>
    {props.localSheet ? <SheetFaceThumb path={props.localSheet} isBody={Boolean(props.localSheetIsBody)} label={portraitTitle} size={64} borderRadius={radius.sm} /> :
      <InputPhoto path={props.inputPath} onPick={props.onPick} />}
    {showProfiles && props.profiles && (
      <ProfileSelectorRow profiles={props.profiles} activeProfileId={props.activeProfileId}
        onSelectProfile={props.onSelectProfile} onAddProfile={props.onAddProfile} />
    )}
    {props.localSource}
    {!props.localFooter && <FaceChoice decision={decision} source={source} faceSheet={props.faceSheet ?? null} onFace={props.onFace} onSelect={() => props.onSourceChange?.("face")} />}
    {!showProfiles && <ReferenceThumb decision={decision} />}
    <SectionTitle eyebrow="PROPORTION">{t("detail.ratio")}</SectionTitle>
    <ChoiceChips options={ratios} value={props.ratio} onChange={props.setRatio} />
  </Screen>;
}

function pressReference(props: Props & { decision: StyleReference }, payment: TrialPayment) {
  if (props.decision.primary === "pick-body") props.onBody?.();
  else if (props.decision.primary === "enroll") props.onFace();
  else if (props.decision.primary === "pick-photo") props.onPick();
  else if (props.decision.kind === "photo") props.onGo(payment);
  else if (props.decision.path) props.onGo(payment, props.decision.path);
}

function pressFaceOnly(props: Props & { sheets: { face: string | null } }, payment: TrialPayment) {
  const only = faceOnlyReference(props.sheets.face);
  if (only.path) props.onGo(payment, only.path);
  else props.onFace();
}

function TrialFraming(props: { styleFraming: StyleFraming; framing: StyleFraming; onFraming?: (framing: StyleFraming) => void }) {
  const [open, setOpen] = useState(false);
  const frames = trialFrames.some((item) => sameFrame(item.framing, props.styleFraming))
    ? trialFrames
    : [{ label: "피드 구도", framing: props.styleFraming }, ...trialFrames];
  return <View accessibilityLabel="시험 구도" style={styles.trial}>
    <Button label="시험 구도" kind="text" onPress={() => setOpen((current) => !current)} />
    {open && frames.map((item) => <Button key={item.label} label={item.label} kind={sameFrame(props.framing, item.framing) ? "primary" : "text"} onPress={() => props.onFraming?.(item.framing)} />)}
  </View>;
}

function sameFrame(left: StyleFraming, right: StyleFraming) {
  return left.framing === right.framing && left.people === right.people;
}

function faceOnlyLabel(
  price: number,
  balance: number,
  t: LocaleContextValue["t"],
  formatNum: LocaleContextValue["formatNum"],
) {
  if (price <= 0) return t("quote.faceOnly");
  const short = price - balance;
  if (short > 0) return t("quote.faceOnlyShort", { short: formatNum(short) });
  return t("quote.faceOnlyPrice", { price: formatNum(price) });
}

function localizeFaceReason(reason: string | null, t: LocaleContextValue["t"]): string | null {
  if (!reason) return null;
  if (reason.includes("구도가 지정")) return t("quote.missingFraming");
  if (reason.includes("여러 사람")) return t("quote.groupUnsupported");
  return reason;
}

function formatProfileLabel(label: string, t: LocaleContextValue["t"]): string {
  const match = /^인물 (\d+)$/.exec(label);
  return match ? t("profile.defaultName", { n: match[1] }) : label;
}

function FaceChoice(props: { decision: StyleReference; source: FrameSource; faceSheet: string | null; onFace: () => void; onSelect: () => void }) {
  const palette = usePalette();
  const { t } = useLocale();
  if (!props.decision.faceEnabled) return <View style={styles.trial}>
    <Button label={t("detail.myFace")} icon="user" disabled onPress={() => undefined} />
    <Text style={[styles.quoteBody, { color: palette.textSecondary }]}>{localizeFaceReason(props.decision.faceReason, t)}</Text>
  </View>;
  const enroll = props.faceSheet === null;
  return <Button label={enroll ? t("detail.registerFace") : t("detail.myFace")} icon="user" kind={props.source === "face" ? "primary" : "text"}
    onPress={enroll ? props.onFace : props.onSelect} />;
}

function ProfileSelectorRow({ profiles, activeProfileId, onSelectProfile, onAddProfile }: {
  profiles: ReadonlyArray<FaceProfile>;
  activeProfileId?: string | null;
  onSelectProfile?: (profileId: string) => void;
  onAddProfile?: () => void;
}) {
  const palette = usePalette();
  const { t } = useLocale();
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.profileRow}>
      {profiles.map((profile) => {
        const active = profile.id === activeProfileId;
        const displayLabel = formatProfileLabel(profile.label, t);
        return (
          <SpringPressable key={profile.id} scaleTo={0.96} accessibilityRole="button"
            accessibilityLabel={displayLabel} accessibilityState={{ selected: active }}
            onPress={() => onSelectProfile?.(profile.id)}
            style={[styles.profileChip, {
              backgroundColor: palette.surface,
              borderColor: active ? palette.accent : palette.border,
              borderWidth: active ? 1.5 : StyleSheet.hairlineWidth,
            }]}>
            <SheetFaceThumb path={profile.body?.path ?? profile.face.path} isBody={Boolean(profile.body)}
              label={displayLabel} size={48} borderRadius={radius.sm} />
            <Text numberOfLines={1} style={[styles.profileLabel, { color: active ? palette.text : palette.textSecondary }, active && styles.profileLabelActive]}>
              {displayLabel}
            </Text>
          </SpringPressable>
        );
      })}
      {onAddProfile && (
        <SpringPressable scaleTo={0.96} accessibilityRole="button" accessibilityLabel={t("detail.addPerson")} onPress={onAddProfile}
          style={[styles.profileChip, styles.addProfileChip, { backgroundColor: palette.surfaceTint, borderColor: palette.border }]}>
          <View style={[styles.addProfileIcon, { borderColor: palette.border }]}>
            <Icon name="plus" size={18} color={palette.text} />
          </View>
          <Text numberOfLines={1} style={[styles.profileLabel, { color: palette.text }]}>{t("detail.addPerson")}</Text>
        </SpringPressable>
      )}
    </ScrollView>
  );
}

function ReferenceThumb({ decision }: { decision: StyleReference }) {
  const palette = usePalette();
  const { t } = useLocale();
  const tight = useTightLayout();
  if (!decision.path) return null;
  const label = decision.kind === "body-sheet" ? t("enroll.bodySheetLabel") : t("detail.myFace");
  return <View style={[styles.input, tight && styles.inputTight, { backgroundColor: palette.surface, borderColor: palette.border }]}>
    <SheetFaceThumb path={decision.path} isBody={decision.kind === "body-sheet"} label={label} size={64} borderRadius={radius.sm} />
    <Text style={[styles.inputText, { color: palette.text }]}>{label}</Text>
  </View>;
}

const styles = StyleSheet.create({
  photoWrap: { alignSelf: "center" },
  photo: { overflow: "hidden", borderRadius: radius.page, borderWidth: 1 },
  titleBlock: { gap: 3 },
  eyebrow: { fontSize: 11, lineHeight: 15, fontWeight: "600", letterSpacing: 2.2, includeFontPadding: false },
  styleTitle: {
    fontSize: fontSize.heading, lineHeight: Math.round(fontSize.heading * 1.3),
    fontWeight: "600", letterSpacing: -0.3, includeFontPadding: false,
  },
  expectation: {
    flexDirection: "row", alignItems: "flex-start", gap: space.sm,
  },
  expectationIcon: { marginTop: 3 },
  expectationText: {
    flex: 1, fontSize: fontSize.caption, lineHeight: Math.round(fontSize.caption * 1.45),
    includeFontPadding: false,
  },
  input: {
    flexDirection: "row", alignItems: "center", gap: space.md, padding: space.sm, paddingRight: space.md,
    borderRadius: radius.card, borderWidth: 1,
  },
  inputTight: { flexWrap: "wrap", alignItems: "center" },
  thumb: { width: 64, height: 64, borderRadius: radius.md, overflow: "hidden", alignItems: "center", justifyContent: "center" },
  inputText: {
    flex: 1, fontSize: fontSize.body, lineHeight: Math.round(fontSize.body * 1.35),
    fontWeight: "500", includeFontPadding: false,
  },
  inputTextTight: { flexBasis: "55%" },
  changeRow: { flexDirection: "row", alignItems: "center", gap: 2 },
  change: {
    fontSize: fontSize.caption, lineHeight: Math.round(fontSize.caption * 1.3),
    fontWeight: "600", letterSpacing: 0.3, includeFontPadding: false,
  },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  chipWrap: { flexShrink: 0 },
  chip: {
    minWidth: touchMin, minHeight: touchMin, justifyContent: "center", paddingHorizontal: space.md, paddingVertical: space.sm,
    borderRadius: radius.pill, borderWidth: 1, flexShrink: 0,
  },
  chipText: {
    fontSize: fontSize.body, lineHeight: Math.round(fontSize.body * 1.3),
    fontWeight: "600", textAlign: "center", includeFontPadding: false,
  },
  quoteCaption: { fontSize: fontSize.caption, lineHeight: Math.round(fontSize.caption * 1.4), includeFontPadding: false },
  quoteBody: { fontSize: fontSize.body, lineHeight: Math.round(fontSize.body * 1.4), includeFontPadding: false },
  trial: { gap: space.xs },
  profileRow: { flexDirection: "row", alignItems: "center", gap: space.sm, paddingVertical: 2 },
  profileChip: {
    width: 78, alignItems: "center", justifyContent: "center", gap: space.xs,
    paddingHorizontal: space.xs, paddingVertical: space.sm, borderRadius: radius.md,
  },
  addProfileChip: { borderWidth: StyleSheet.hairlineWidth },
  addProfileIcon: {
    width: 48, height: 48, borderRadius: radius.sm, borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center", justifyContent: "center",
  },
  profileLabel: { fontSize: fontSize.caption, lineHeight: 16, letterSpacing: 0.2, textAlign: "center", includeFontPadding: false },
  profileLabelActive: { fontWeight: "600" },
});
