// Edit menu for the application menu bar. Kept electron-free so node:test can
// exercise the template, the same convention as context-menu.mjs.
//
// On macOS the edit roles send copy:/paste:/… down the responder chain, which
// reaches the focused webContents and also the native save/open panels, so
// the stock roles stay. On Windows and Linux a role runs against the focused
// BrowserWindow's own webContents — correct for the main window, but wrong
// when a popup/devtools surface holds focus. There each item calls the
// command on the focused webContents instead.

import { nativeText } from "./native-text.mjs";

const text = nativeText("en").edit;
const EDIT_ITEMS = [
  { id: "undo", label: text.undo, accelerator: "CmdOrCtrl+Z" },
  { id: "redo", label: text.redo, accelerator: "CmdOrCtrl+Y" },
  null,
  { id: "cut", label: text.cut, accelerator: "CmdOrCtrl+X" },
  { id: "copy", label: text.copy, accelerator: "CmdOrCtrl+C" },
  { id: "paste", label: text.paste, accelerator: "CmdOrCtrl+V" },
  { id: "pasteAndMatchStyle", label: text.pasteAndMatchStyle, accelerator: "CmdOrCtrl+Shift+V" },
  { id: "delete", label: text.delete },
  null,
  { id: "selectAll", label: text.selectAll, accelerator: "CmdOrCtrl+A" },
];

export function editMenu({ isMac, focused }) {
  if (isMac) return { role: "editMenu" };
  return {
    label: text.edit,
    submenu: EDIT_ITEMS.map((item) => (
      item === null
        ? { type: "separator" }
        : { label: item.label, accelerator: item.accelerator, click: () => focused()?.[item.id]() }
    )),
  };
}
