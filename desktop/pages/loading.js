const api = window.imggen2Desktop;
// Gates the drag strip styling (loading.css); present wherever the shell hides
// the native caption (darwin hiddenInset, win32 titleBarOverlay).
document.documentElement.dataset.platform = api?.platform ?? "";
const $ = (id) => document.getElementById(id);
const boot = document.querySelector(".boot");
const tag = $("tag");
const detail = $("detail");
const errorEl = $("error");
const actions = $("actions");
const DOCUMENT_LOAD_FAILURE_REASON = "document-load-failure";
const recoveryReason = new URLSearchParams(window.location.search).get("reason");
const documentLoadFailed = recoveryReason === DOCUMENT_LOAD_FAILURE_REASON;

let text = null;
const fill = (template, values) => template.replace(/\{(\w+)\}/g, (_match, key) => String(values[key] ?? ""));

let port = null;
let startedAt = 0;
let timer = null;
let lastStatus = null;

function detailText(status) {
  if (status.state === "running") {
    return status.external ? fill(text.native.boot.external, { url: status.url }) : status.url ?? "";
  }
  if (status.state === "starting") {
    const seconds = Math.max(0, Math.round((Date.now() - startedAt) / 1000));
    return [port ? fill(text.native.boot.port, { port }) : null, `${seconds}s`].filter(Boolean).join(" · ");
  }
  return "";
}

function tick() {
  if (lastStatus?.state === "starting") detail.textContent = detailText(lastStatus);
}

function documentRetryUrl(status = lastStatus) {
  if (!documentLoadFailed || status?.state !== "running") return null;
  return status.url ?? null;
}

function render(status) {
  lastStatus = status;
  if (status.state === "starting") {
    if (!timer) {
      startedAt = Date.now();
      timer = setInterval(tick, 1000);
    }
  } else if (timer) {
    clearInterval(timer);
    timer = null;
  }
  const serverFailed = status.state === "error" || status.state === "stopped";
  const retryUrl = documentRetryUrl(status);
  boot.dataset.state = status.state;
  tag.textContent = retryUrl ? text.native.boot.documentLoadFailed : text.native.boot[status.state] ?? status.state;
  detail.textContent = detailText(status);
  errorEl.hidden = !(serverFailed && status.lastError);
  // The reason, and on a blocked start the line that says what to do about it (desktop/lib/locales startupHints).
  errorEl.textContent = [status.lastError, status.hint].filter(Boolean).join("\n");
  $("restart").textContent = retryUrl ? text.native.boot.retryDocument : text.restart;
  actions.hidden = !(serverFailed || retryUrl);
}

$("restart").addEventListener("click", () => {
  const retryUrl = documentRetryUrl();
  if (retryUrl) {
    window.location.replace(retryUrl);
    return;
  }
  void api.restartServer();
});
$("logs").addEventListener("click", () => api.openLogs());
$("settings").addEventListener("click", () => api.openSettings());

async function init() {
  text = await api.getSettingsText();
  document.documentElement.lang = text.lang;
  $("restart").textContent = text.restart;
  $("logs").textContent = text.logs;
  $("settings").textContent = text.windowTitle;
  tag.textContent = text.native.boot.starting;
  api.onStatus(render);
  // Port and version only decorate the page; a failed read must not block status updates.
  const [settings, info] = await Promise.all([
    api.getSettings().catch(() => null),
    api.getInfo().catch(() => null),
  ]);
  port = settings?.port ?? null;
  if (info?.appVersion) $("foot").textContent = fill(text.native.boot.foot, { version: info.appVersion });
  render(await api.getStatus());
}

void init();
