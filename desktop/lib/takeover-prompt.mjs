import { nativeText } from "./native-text.mjs";
import { fillText } from "./menu-text.mjs";

export function describeLauncher(launcher, serviceManaged = false, locale = "en") {
  const text = nativeText(locale).takeover.launchers;
  if (serviceManaged) return text.service;
  return text[launcher] ?? text.other;
}

/** The text of the takeover question, kept pure so it can be tested. */
export function takeoverPromptOptions(status, locale = "en") {
  const text = nativeText(locale).takeover;
  const r = status.runtime;
  const managed = status.serviceOwnership === "managed";
  const lines = [
    fillText(text.running, { launcher: describeLauncher(r.launcher, managed, locale), version: r.version ? ` ${r.version}` : "", url: r.url, pid: r.pid }),
    "",
    text.useDetail,
    text.keepDetail,
  ];
  if (managed) lines.push("", text.managed);
  return {
    type: "question",
    buttons: [text.use, text.keep],
    defaultId: 0,
    cancelId: 1,
    message: text.message,
    detail: lines.join("\n"),
    checkboxLabel: text.remember,
    checkboxChecked: false,
  };
}

export async function askTakeover({ dialog, status, parent, locale = "en" }) {
  const options = takeoverPromptOptions(status, locale);
  const { response, checkboxChecked } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
  return { approve: response === 0, remember: checkboxChecked === true };
}
