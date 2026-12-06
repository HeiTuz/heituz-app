const bridge = window.imggen2Desktop;
const $ = (id) => document.getElementById(id);
const REFRESH_MS = 3000;
const TEXT = bridge.trayText;
const STATE_TEXT = TEXT.tray;
const fill = (template, values) => template.replace(/\{(\w+)\}/g, (_m, key) => String(values[key] ?? ""));
let timer = null;

function applyStaticText() {
  const P = TEXT.popup;
  document.documentElement.lang = TEXT.lang;
  $("status").textContent = STATE_TEXT.stopped;
  $("settings").title = P.settings;
  $("settings").setAttribute("aria-label", P.settings);
  $("t-generating").textContent = P.generating;
  $("jobs-empty").textContent = P.noJobs;
  $("t-recent").textContent = P.recent;
  $("recent-empty").textContent = P.nothing;
  for (const id of ["open", "browser", "folder", "quit"]) $(id).textContent = P[id];
}

if (bridge.trayAcrylic) document.body.classList.add("is-acrylic");

function renderStatus(status) {
  const el = $("status");
  const state = status?.state ?? "stopped";
  el.dataset.state = state;
  const host = status?.url ? ` · ${status.url.replace(/^https?:\/\//, "")}` : "";
  el.textContent = state === "error" && status.lastError ? `${STATE_TEXT.error}: ${status.lastError}` : `${STATE_TEXT[state] ?? state}${state === "running" ? host : ""}`;
  // "Open" stays enabled: the window is also the recovery surface (its loading
  // page offers Start/Restart and Open Server Log when the server is down).
  $("browser").disabled = state !== "running";
}

function renderUpdate(state) {
  const phase = state.phase;
  const version = state.availableVersion;
  const visible = ["available", "downloading", "downloaded"].includes(phase) || (phase === "error" && version);
  $("update").hidden = !visible;
  if (!visible) return;
  const P = TEXT.popup;
  const values = { version, progress: state.progress ?? 0, error: state.error };
  const texts = {
    available: fill(P.updateAvailable, values),
    downloading: fill(P.updateDownloading, values),
    downloaded: fill(P.updateReady, values),
    error: fill(P.updateFailed, values),
  };
  const button = $("update-action");
  $("update-text").textContent = texts[phase];
  button.textContent = phase === "downloaded" ? P.restart : phase === "error" ? P.retry : P.download;
  button.disabled = phase === "downloading";
  button.onclick = () => { void (phase === "downloaded" ? bridge.installUpdate() : bridge.downloadUpdate()); };
}

async function refreshUpdate() {
  try {
    renderUpdate(await bridge.getUpdateState());
  } catch (error) {
    console.warn("tray update state failed", error);
  }
}

function elapsed(startedAt) {
  if (!startedAt) return "";
  const s = Math.max(0, Math.round((Date.now() - startedAt) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

function renderJobs(jobs) {
  const list = $("jobs");
  list.replaceChildren(...jobs.map((job) => {
    const li = document.createElement("li");
    const p = document.createElement("span");
    p.className = "p";
    p.textContent = job.prompt || job.kind || TEXT.popup.generation;
    const m = document.createElement("span");
    m.className = "m";
    m.textContent = [job.kind, job.phase, elapsed(job.startedAt)].filter(Boolean).join(" · ");
    li.append(p, m);
    return li;
  }));
  $("job-count").textContent = String(jobs.length);
  $("jobs-empty").hidden = jobs.length > 0;
}

function recentTile(item) {
  if (item.isVideo) {
    const label = document.createElement("span");
    label.className = "tray__video";
    label.textContent = `▶ ${TEXT.native.video}`;
    return label;
  }
  const img = document.createElement("img");
  img.src = item.thumb;
  img.alt = item.filename;
  img.loading = "lazy";
  return img;
}

function renderRecent(recent, error) {
  const grid = $("recent");
  grid.replaceChildren(...recent.filter((r) => r.thumb || r.isVideo).map((item) => {
    const btn = document.createElement("button");
    btn.title = item.filename;
    btn.append(recentTile(item));
    btn.addEventListener("click", () => { void bridge.openApp(); void bridge.hideTrayPopup(); });
    return btn;
  }));
  const empty = $("recent-empty");
  empty.textContent = error ? fill(TEXT.popup.loadFailed, { error }) : TEXT.popup.nothing;
  empty.hidden = grid.children.length > 0 && !error;
}

async function refresh() {
  try {
    const snap = await bridge.getTraySnapshot();
    renderStatus(snap.status);
    renderJobs(snap.jobs);
    renderRecent(snap.recent, snap.error);
  } catch (error) {
    console.warn("tray snapshot failed", error);
  }
}

function setVisible(visible) {
  clearInterval(timer);
  timer = null;
  if (!visible) return;
  void refresh();
  void refreshUpdate();
  timer = setInterval(refresh, REFRESH_MS);
}

const act = (fn) => () => { void fn(); void bridge.hideTrayPopup(); };
applyStaticText();
$("open").addEventListener("click", act(bridge.openApp));
$("browser").addEventListener("click", act(bridge.openInBrowser));
$("folder").addEventListener("click", act(bridge.openGenerated));
$("settings").addEventListener("click", act(bridge.openSettings));
$("quit").addEventListener("click", () => void bridge.quit());
bridge.onUpdateState(renderUpdate);
bridge.onStatus(renderStatus);
bridge.onTrayVisibility(setVisible);
setVisible(true);
