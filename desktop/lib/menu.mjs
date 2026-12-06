import { Menu, app, webContents } from "electron";
import { trayUpdateItem } from "./update-state.mjs";
import { editMenu } from "./edit-menu.mjs";
import { menuText } from "./menu-text.mjs";

const isMac = process.platform === "darwin";

function localizeEditMenu(menu, locale) {
  const source = menuText("en").native.edit;
  const text = menuText(locale).native.edit;
  return {
    ...menu,
    ...(menu.label ? { label: text.edit } : {}),
    ...(menu.submenu ? { submenu: menu.submenu.map((item) => {
      const key = Object.keys(source).find((key) => source[key] === item.label);
      return key ? { ...item, label: text[key] } : item;
    }) } : {}),
  };
}

/* The main window's own webContents is the app, but reload/zoom should still
   follow whichever surface is focused (popups, devtools) — target it directly. */
function focused() {
  return webContents.getFocusedWebContents();
}

function zoomBy(delta) {
  const wc = focused();
  if (wc) wc.setZoomLevel(delta === 0 ? 0 : wc.getZoomLevel() + delta);
}

function viewMenu(actions, t) {
  return {
    label: t.view,
    submenu: [
      { label: t.back, accelerator: isMac ? "Cmd+[" : "Alt+Left", click: (_item, window) => actions.goBack(window) },
      { type: "separator" },
      { label: t.reload, accelerator: "CmdOrCtrl+R", click: () => focused()?.reload() },
      { label: t.forceReload, accelerator: "CmdOrCtrl+Shift+R", click: () => focused()?.reloadIgnoringCache() },
      { label: t.devTools, accelerator: isMac ? "Alt+Cmd+I" : "Ctrl+Shift+I", click: () => focused()?.toggleDevTools() },
      { type: "separator" },
      { label: t.actualSize, accelerator: "CmdOrCtrl+0", click: () => zoomBy(0) },
      { label: t.zoomIn, accelerator: "CmdOrCtrl+Plus", click: () => zoomBy(0.5) },
      { label: t.zoomOut, accelerator: "CmdOrCtrl+-", click: () => zoomBy(-0.5) },
      { type: "separator" },
      { role: "togglefullscreen" },
    ],
  };
}

function updateItems(actions, updateState, locale) {
  const item = trayUpdateItem(updateState, locale);
  const actionMap = {
    check: () => actions.checkForUpdates(),
    download: () => actions.downloadUpdate(),
    install: () => actions.installUpdate({ confirm: false }),
  };
  return item ? [{ label: item.label, enabled: item.enabled, click: actionMap[item.action] }] : [];
}

function appMenu(actions, updateState, locale, t) {
  return {
    label: app.name,
    submenu: [
      { role: "about" },
      { type: "separator" },
      ...updateItems(actions, updateState, locale),
      { type: "separator" },
      { label: t.settings, accelerator: "Cmd+,", click: () => actions.openSettings() },
      { type: "separator" },
      { role: "services" },
      { type: "separator" },
      { role: "hide" },
      { role: "hideOthers" },
      { role: "unhide" },
      { type: "separator" },
      { label: t.quit, accelerator: "Cmd+Q", click: () => actions.quit() },
    ],
  };
}

function serverMenu(actions, updateState, locale, t) {
  return {
    label: t.server,
    submenu: [
      { label: t.openApp, accelerator: "CmdOrCtrl+O", click: () => actions.openApp() },
      { label: t.openBrowser, click: () => actions.openInBrowser() },
      { label: t.openGenerated, click: () => actions.openGenerated() },
      { type: "separator" },
      { label: t.restartServer, accelerator: "CmdOrCtrl+Alt+R", click: () => actions.restartServer() },
      ...(actions.developmentEdition ? [{ type: "checkbox", label: t.developmentFeatures, checked: actions.developmentFeaturesOn(), click: (item) => actions.setDevelopmentFeatures(item.checked) }] : []),
      ...(isMac ? [] : updateItems(actions, updateState, locale)),
      { label: t.openLog, click: () => actions.openLogs() },
      ...(isMac ? [] : [
        { type: "separator" },
        { label: t.settings, accelerator: "Ctrl+,", click: () => actions.openSettings() },
        { type: "separator" },
        { label: t.quit, accelerator: "Ctrl+Q", click: () => actions.quit() },
      ]),
    ],
  };
}

export function installApplicationMenu(actions, updateState, locale = "en") {
  const t = menuText(locale).menu;
  const template = [
    ...(isMac ? [appMenu(actions, updateState, locale, t)] : []),
    serverMenu(actions, updateState, locale, t),
    localizeEditMenu(editMenu({ isMac, focused }), locale),
    viewMenu(actions, t),
    { role: "windowMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
