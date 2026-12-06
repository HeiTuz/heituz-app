import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

// The mobile compose sheet (its inert/backdrop/tab wiring and the focus owner that returned focus to the bar button) was never drawn and is
// deleted with its top bar. These are the absence checks that replace the old accessibility contract.
test("the mobile compose sheet, its top bar and its focus owner are gone", () => {
  for (const file of ["components/MobileComposeSheet.tsx", "components/MobileAppBar.tsx", "components/MobileSettingsToggle.tsx", "lib/mobileComposeSheetFocus.ts"]) {
    assert.equal(existsSync(`ui/src/${file}`), false, file);
  }
});

test("the responsive layout stylesheet no longer styles the sheet or the bar", () => {
  const responsiveCss = readFileSync("ui/src/styles/responsive-layout.css", "utf8");
  assert.doesNotMatch(responsiveCss, /\.compose-sheet|\.mobile-app-bar|\.mobile-sheet-tabs/);
});
