import type { CharacterSheetField } from "../../../shared/workflow/characterSheet";

export type CharacterSheetOption = readonly [value: string, label: string];
export type CharacterSheetSelectField = Exclude<CharacterSheetField, "extra">;

export function characterSheetOptions(t: (key: string) => string): Record<CharacterSheetSelectField, readonly CharacterSheetOption[]> {
  const reference: CharacterSheetOption = ["", t("workflow.characterSheet.sameAsReference")];
  return {
    height: [reference, ["short", t("workflow.characterSheet.options.short")], ["average", t("workflow.characterSheet.options.average")], ["tall", t("workflow.characterSheet.options.tall")]],
    bodyType: [reference, ["skinny", t("workflow.characterSheet.options.skinny")], ["slim", t("workflow.characterSheet.options.slim")],
      ["average", t("workflow.characterSheet.options.average")], ["athletic", t("workflow.characterSheet.options.athletic")],
      ["muscular", t("workflow.characterSheet.options.muscular")], ["chubby", t("workflow.characterSheet.options.chubby")],
      ["hourglass", t("workflow.characterSheet.options.hourglass")], ["full hourglass", t("workflow.characterSheet.options.fullHourglass")],
      ["soft curves", t("workflow.characterSheet.options.softCurves")], ["pear", t("workflow.characterSheet.options.pear")],
      ["inverted triangle", t("workflow.characterSheet.options.invertedTriangle")], ["straight", t("workflow.characterSheet.options.straight")]],
    hairColor: [reference, ["black", t("workflow.characterSheet.options.black")], ["brown", t("workflow.characterSheet.options.brown")],
      ["blonde", t("workflow.characterSheet.options.blonde")], ["red", t("workflow.characterSheet.options.red")],
      ["silver", t("workflow.characterSheet.options.silver")], ["white", t("workflow.characterSheet.options.white")]],
    photoStyle: [["realistic photo", t("workflow.characterSheet.options.realistic")], ["hyperrealistic", t("workflow.characterSheet.options.hyperrealistic")],
      ["game character", t("workflow.characterSheet.options.gameCharacter")], ["anime", t("workflow.characterSheet.options.anime")], ["3D render", t("workflow.characterSheet.options.render3d")]],
    upperBodyAngle: [["front", t("workflow.characterSheet.options.front")], ["three-quarter right", t("workflow.characterSheet.options.threeQuarterRight")],
      ["three-quarter left", t("workflow.characterSheet.options.threeQuarterLeft")]],
    emotion: [["neutral", t("workflow.characterSheet.options.neutral")], ["happy", t("workflow.characterSheet.options.happy")],
      ["smiling", t("workflow.characterSheet.options.smiling")], ["joyful", t("workflow.characterSheet.options.joyful")],
      ["serious", t("workflow.characterSheet.options.serious")], ["thoughtful", t("workflow.characterSheet.options.thoughtful")],
      ["confident", t("workflow.characterSheet.options.confident")], ["surprised", t("workflow.characterSheet.options.surprised")],
      ["sad", t("workflow.characterSheet.options.sad")], ["angry", t("workflow.characterSheet.options.angry")],
      ["shy", t("workflow.characterSheet.options.shy")], ["calm", t("workflow.characterSheet.options.calm")]],
  };
}
