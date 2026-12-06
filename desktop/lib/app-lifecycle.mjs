import { AUTOSTART_FLAG } from "./launch-origin.mjs";

const QUEUED_QUIT_VETO_MS = 2_000;
export const QUIT_SIGNALS = ["SIGTERM", "SIGINT"];

function message(error) {
  return error instanceof Error ? error.message : String(error);
}

async function stopAndDispose(supervisor, logger) {
  try {
    await supervisor.stop();
  } catch (error) {
    logger.error(`[desktop] server shutdown failed: ${message(error)}`);
  } finally {
    supervisor.dispose();
  }
}

function createQuitCommit({ lifecycle, windows, onQuitCommitted, logger }) {
  return () => {
    if (lifecycle.committed) return;
    lifecycle.committed = true;
    windows.markQuitting?.();
    try {
      onQuitCommitted();
    } catch (error) {
      logger.error(`[desktop] quit cleanup failed: ${message(error)}`);
    }
  };
}

/** Whether the busy guard lets a stop go ahead. A failing guard counts as a cancel, so the server is never stopped by mistake. */
async function stopAllowed(confirmStop, kind, logger) {
  try {
    return (await confirmStop(kind)) === true;
  } catch (error) {
    logger.error(`[desktop] busy check before ${kind} failed: ${message(error)}`);
    return false;
  }
}

async function resumeMcp(resume, logger) {
  if (!resume) return;
  try { await resume(); }
  catch (error) { logger.error(`[desktop] MCP resume failed: ${message(error)}`); }
}

async function drainMcp({ lifecycle, drain, resume, logger }) {
  try {
    if (drain) await drain();
  } catch (error) {
    if (lifecycle.state !== "update-preparing") throw error;
    lifecycle.state = "running";
    await resumeMcp(resume, logger);
    throw error;
  }
  if (lifecycle.state === "update-preparing") return true;
  await resumeMcp(resume, logger);
  return false;
}

async function prepareForUpdateInstall({ lifecycle, supervisor, settingsStore, logger, confirmStop, mcpDrain, mcpResume }) {
  if (lifecycle.state !== "running") return false;
  if (confirmStop) {
    lifecycle.state = "update-confirming";
    const allowed = await stopAllowed(confirmStop, "update", logger);
    if (lifecycle.state !== "update-confirming") return false;
    if (!allowed) {
      lifecycle.state = "running";
      return false;
    }
  }
  lifecycle.state = "update-preparing";
  if (mcpDrain && !await drainMcp({ lifecycle, drain: mcpDrain, resume: mcpResume, logger })) return false;
  try {
    await supervisor.stop();
    supervisor.dispose();
  } catch (error) {
    // A quit (a signal, an OS shutdown) took over while the server stopped: it owns the exit, so no restart.
    if (lifecycle.state !== "update-preparing") throw error;
    lifecycle.state = "running";
    try {
      await supervisor.start(settingsStore.get());
    } catch (restartError) {
      logger.error(`[desktop] server restart after failed update drain: ${message(restartError)}`);
    }
    await resumeMcp(mcpResume, logger);
    throw error;
  }
  // The same: the quit that took over exits the app, and installing now would race it.
  if (lifecycle.state !== "update-preparing") return false;
  lifecycle.state = "update-install";
  return true;
}

async function abortUpdateInstall({ lifecycle, supervisor, settingsStore, logger, now, vetoQueuedQuit, mcpResume }) {
  if (lifecycle.state !== "update-install") return;
  lifecycle.state = "running";
  if (vetoQueuedQuit) lifecycle.quitVetoUntil = now() + QUEUED_QUIT_VETO_MS;
  try {
    await supervisor.start(settingsStore.get());
  } catch (error) {
    logger.error(`[desktop] server restart after aborted install failed: ${message(error)}`);
  }
  await resumeMcp(mcpResume, logger);
}

export function wireAppLifecycle(options) {
  const {
    app, supervisor, windows, settingsStore, applyDockVisibility,
    powerMonitor = null, onQuitCommitted = () => {}, logger = console, now = Date.now, confirmStop = null,
    // Whether closing the last window keeps the app running; the desktop also needs a tray for it (lib/tray-fallback.mjs).
    keepRunningOnClose = () => settingsStore.get().keepRunningOnClose,
    // Where SIGTERM/SIGINT arrive (`process` on macOS and Linux); null leaves signals to their default handling.
    signals = null,
    mcpDrain = null, mcpResume = null,
  } = options;
  const lifecycle = { state: "running", committed: false, quitVetoUntil: 0, osShutdown: false };
  const commitQuit = createQuitCommit({ lifecycle, windows, onQuitCommitted, logger });
  const quitNow = () => {
    lifecycle.state = "normal-quit";
    commitQuit();
    windows.closeAllForQuit();
    void stopAndDispose(supervisor, logger).finally(() => app.exit(0));
  };

  // A login relaunch (the OS fires the login item again while HeiTuz already runs)
  // carries --autostart; only a manual relaunch asks for the window.
  app.on("second-instance", (_event, argv) => {
    if (!Array.isArray(argv) || !argv.includes(AUTOSTART_FLAG)) windows.showMain();
  });
  app.on("activate", () => windows.showMain());
  app.on("window-all-closed", () => {
    if (lifecycle.state !== "running") return;
    if (!keepRunningOnClose()) app.quit();
    else applyDockVisibility(settingsStore.get(), windows);
  });
  // The OS is logging out or shutting down: a question would hold it ("HeiTuz cancelled the logout"), so the next quit skips the busy guard.
  // A running generation ends up unknown, as with "stop now". preventDefault asks Electron to delay the shutdown while the server stops.
  powerMonitor?.on("shutdown", (event) => {
    lifecycle.osShutdown = true;
    event?.preventDefault?.();
    app.quit();
  });
  // `kill`, a service manager or Ctrl+C in the terminal that started the app: nobody is there to answer a question, so the quit
  // takes the shutdown path above (no busy question; the desktop's own server is stopped, a guest server is left alone).
  for (const signal of QUIT_SIGNALS) {
    signals?.on(signal, () => {
      // A listener turns off Node's own exit on this signal, so a repeat (a second Ctrl+C) is the way to stop waiting for the
      // server: exit now. The desktop's own server may then be left running and is found as a guest at the next start.
      if (lifecycle.state === "normal-quit") {
        logger.warn?.(`[desktop] ${signal} received again: exiting without waiting for the server`);
        app.exit(1);
        return;
      }
      logger.warn?.(`[desktop] ${signal} received: quitting without questions`);
      lifecycle.osShutdown = true;
      app.quit();
    });
  }
  app.on("before-quit", (event) => {
    if (lifecycle.state === "update-install") { commitQuit(); return; }
    event.preventDefault();
    if (lifecycle.osShutdown && lifecycle.state !== "normal-quit") return quitNow();
    if (lifecycle.quitVetoUntil > now()) { lifecycle.quitVetoUntil = 0; return; }
    // A quit while a busy question is open or a wait runs joins it: the guard asks again so "now" or "cancel" ends the wait.
    if (confirmStop && (lifecycle.state === "quit-confirming" || lifecycle.state === "update-confirming")) {
      void confirmStop("quit");
      return;
    }
    if (lifecycle.state !== "running") return;
    if (!confirmStop) return quitNow();
    lifecycle.state = "quit-confirming";
    void stopAllowed(confirmStop, "quit", logger).then((allowed) => {
      if (lifecycle.state !== "quit-confirming") return;
      if (allowed) quitNow();
      else lifecycle.state = "running";
    });
  });

  return {
    prepareForUpdateInstall: () => prepareForUpdateInstall({ lifecycle, supervisor, settingsStore, logger, confirmStop, mcpDrain, mcpResume }),
    // An install that does not happen must not leave the app
    // drained — go back to running and bring the server the update stopped back.
    abortUpdateInstall: ({ vetoQueuedQuit = false } = {}) => abortUpdateInstall({
      lifecycle, supervisor, settingsStore, logger, now, vetoQueuedQuit, mcpResume,
    }),
  };
}

