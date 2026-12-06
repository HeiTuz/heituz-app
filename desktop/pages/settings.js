const api = window.imggen2Desktop;
const BOOL_IDS = ["devLogging", "openAtLogin", "startHidden", "menubarOnly", "keepRunningOnClose", "autoUpdate"];
const TEXT_IDS = ["configDir", "nodeBinary"];
const SELECT_IDS = ["existingServer"];
const $ = (id) => document.getElementById(id);

// The words arrive from the main process (desktop/lib/settings-text.mjs), picked by the app's locale.
let T = null;

function guestText(guest) {
  const launcher = guest.serviceManaged ? "Service" : { foreground: "Foreground", background: "Background", desktop: "Desktop" }[guest.launcher] ?? "Other";
  return T.guestBy.replace("{by}", T[`launcher${launcher}`]).replace("{pid}", guest.pid);
}

function renderText(text) {
  T = text;
  document.documentElement.lang = text.lang;
  document.title = text.windowTitle;
  for (const el of document.querySelectorAll("[data-t]")) el.textContent = text[el.dataset.t];
  $("nodeBinary").placeholder = text.nodeBinaryPlaceholder;
  $("configDir").placeholder = text.configDirPlaceholder;
}

async function refreshPending() {
  $("pending").hidden = (await api.getPendingRestart()).length === 0;
}

function renderStatus(status) {
  $("dot").className = `dot ${status.state}`;
  $("status-label").textContent = T[status.state] ?? status.state;
  const guest = status.ownership === "guest" ? status.guest : null;
  const detail = status.state === "running"
    ? `${status.url}${guest ? ` (${guestText(guest)})` : ` · pid ${status.pid}`}`
    : [status.lastError ?? status.note, status.hint].filter(Boolean).join(" — ") || "—";
  $("status-detail").textContent = detail;
  $("restart").disabled = !!guest;
  $("restart").textContent = status.state === "stopped" ? T.startServer : T.restart;
  $("use-bundled").hidden = !guest;
  $("use-bundled").disabled = !!guest?.takeoverBlocker;
  $("use-bundled").title = guest?.takeoverBlocker ?? "";
}

function renderPhone(phone) {
  const t = phone.text;
  $("phone-title").textContent = t.title;
  $("phone-hint").textContent = t.toggleHint;
  $("phoneAccess").setAttribute("aria-label", t.toggle);
  $("phoneAccess").checked = phone.enabled;
  $("phoneAccess").disabled = !phone.available;
  $("phone-unavailable").hidden = phone.available;
  $("phone-unavailable").textContent = t.unavailable;
  $("phone-details").hidden = !phone.enabled;
  $("phone-address-label").textContent = t.address;
  $("phone-token-label").textContent = t.token;
  $("phone-address").textContent = phone.addresses.length ? phone.addresses.join("\n") : t.noAddress;
  $("phone-token").textContent = phone.token;
  $("phone-copy-address").textContent = t.copy;
  $("phone-copy-address").hidden = phone.addresses.length === 0;
  $("phone-copy-token").textContent = t.copy;
  $("phone-reissue").textContent = t.reissue;
  $("phone-reissue-hint").textContent = t.reissueHint;
  $("phone-firewall").textContent = t.firewall;
}

async function refreshPhone() {
  renderPhone(await api.getPhoneState());
}

function fill(settings) {
  $("port").value = settings.port;
  for (const id of BOOL_IDS) $(id).checked = !!settings[id];
  for (const id of TEXT_IDS) $(id).value = settings[id] ?? "";
  for (const id of SELECT_IDS) $(id).value = settings[id];
}

async function save(patch) {
  fill(await api.saveSettings(patch));
  await refreshPending();
}

function bind() {
  for (const id of BOOL_IDS) $(id).addEventListener("change", (e) => save({ [id]: e.target.checked }));
  for (const id of TEXT_IDS) $(id).addEventListener("change", (e) => save({ [id]: e.target.value }));
  for (const id of SELECT_IDS) $(id).addEventListener("change", (e) => save({ [id]: e.target.value }));
  $("port").addEventListener("change", (e) => save({ port: Number(e.target.value) }));
  $("phoneAccess").addEventListener("change", async (e) => {
    renderPhone(await api.setPhoneAccess(e.target.checked));
  });
  $("phone-reissue").addEventListener("click", async () => renderPhone(await api.rotatePhoneToken()));
  $("phone-copy-address").addEventListener("click", () => api.copyPhoneValue("address"));
  $("phone-copy-token").addEventListener("click", () => api.copyPhoneValue("token"));
  $("restart").addEventListener("click", () => api.restartServer());
  $("restart-now").addEventListener("click", async () => { await api.restartServer(); await refreshPending(); });
  $("use-bundled").addEventListener("click", () => api.useBundledServer());
  $("check-updates").addEventListener("click", () => api.checkForUpdates());
  $("logs").addEventListener("click", () => api.openLogs());
  $("config").addEventListener("click", () => api.openConfigDir());
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" || ((e.metaKey || e.ctrlKey) && e.key === "w")) api.closeWindow();
  });
}

async function init() {
  if (api.platform !== "darwin") {
    for (const el of document.querySelectorAll("[data-mac-only]")) el.remove();
  }
  bind();
  renderText(await api.getSettingsText());
  fill(await api.getSettings());
  renderStatus(await api.getStatus());
  await refreshPhone();
  await refreshPending();
  api.onStatus((status) => { renderStatus(status); void refreshPhone(); void refreshPending(); });
  const info = await api.getInfo();
  $("check-updates").disabled = info.updaterActive === false;
  $("info").textContent = `HeiTuz ${info.appVersion} · Electron ${info.electron} · Node ${info.node} · ${info.platform}/${info.arch}`;
}

void init();
