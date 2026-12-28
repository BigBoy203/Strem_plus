import mod from "systray2";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { log } from "./log.js";

// systray2 is CJS; the class lands at a different depth depending on interop.
const SysTray =
  typeof mod === "function" ? mod : typeof mod.default === "function" ? mod.default : mod.default?.default;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SEPARATOR = SysTray?.separator ?? { title: "<SEPARATOR>", enabled: false };

// The Strem+ tray icon. Status lines at the top (downloads, what's on the TV, Discord, VPN, the TV
// add-on), then actions. The icon itself shows the state: a purple ⬇ badge while downloading, grey
// ⏸ while paused, orange ! when something needs a look (see stremplus.js). If the tray helper can't
// start (binary missing, no session...), it degrades to a no-op so everything keeps running headless.
//
// Clicks are matched by item object, not by title, because titles change (Pause / Resume).
export async function createSystrayTray(handlers = {}) {
  let systray = null;
  const icons = {};
  for (const [state, file] of Object.entries({ idle: "stremplus.ico", downloading: "stremplus-dl.ico", paused: "stremplus-paused.ico", warn: "stremplus-warn.ico" })) {
    try { icons[state] = readFileSync(join(ROOT, "assets", file)).toString("base64"); } catch (_) {}
  }
  icons.idle ||= readFileSync(join(ROOT, "assets", "stremio.ico")).toString("base64");

  const line = (title) => ({ title, tooltip: "", enabled: false });
  const act = (title, tooltip, run) => ({ title, tooltip, enabled: true, run });
  const L = {
    downloads: line("Downloads: checking…"),
    tv: { ...line(""), hidden: true },
    discord: line("Discord: starting…"),
    vpn: { ...line(""), hidden: true },
    addon: { ...line(""), hidden: true },
  };
  const A = {
    openStremio: act("Open Stremio", "Opens Stremio (through the Strem+ shortcut)", () => handlers.onOpenStremio?.()),
    pause: act("Pause downloads", "Stop every download until you resume", () => handlers.onTogglePause?.()),
    pauseOff: { ...act("Pause downloads and turn off the VPN", "Pauses downloads and turns the VPN off; resuming turns it back on", () => handlers.onPauseAndVpnOff?.()), hidden: true },
    newServer: { ...act("Switch to a new VPN server", "Reconnects to a different server (downloads stuck on a stale one)", () => handlers.onNewVpnServer?.()), hidden: true },
    folder: act("Open download folder", "Your downloads in Explorer", () => handlers.onOpenDownloads?.()),
    restartHelper: act("Restart the downloads helper", "Ends the helper; it starts again by itself in a few seconds", () => handlers.onRestartHelper?.()),
    helperLog: act("Open the helper's log", "helper.log", () => handlers.onOpenHelperLog?.()),
    config: act("Open Strem+ settings (config.json)", "Edit settings", () => handlers.onOpenConfig?.()),
    appFolder: act("Open the Strem+ folder", "Open the install folder", () => handlers.onOpenFolder?.()),
    quit: act("Quit Strem+", "Stops Strem+ and the Discord status (downloads keep their place)", () => handlers.onQuit?.()),
  };
  const more = { title: "More", tooltip: "", enabled: true, items: [A.restartHelper, A.helperLog, SEPARATOR, A.config, A.appFolder] };
  const items = [L.downloads, L.tv, L.discord, L.vpn, L.addon, SEPARATOR, A.openStremio, A.pause, A.pauseOff, A.newServer, A.folder, more, SEPARATOR, A.quit];
  const menu = { icon: icons.idle, title: "", tooltip: "Strem+", items };
  let iconState = "idle";

  try {
    systray = new SysTray({ menu, debug: false, copyDir: true });
    await systray.ready();
    systray.onClick((action) => { try { action?.item?.run?.(); } catch (err) { log.warn(`Tray action failed: ${err.message}`); } });
    log.debug("Tray icon ready");
  } catch (err) {
    log.warn(`Tray icon unavailable (running headless): ${err.message}`);
    systray = null;
  }

  const clip = (t) => (t.length > 90 ? `${t.slice(0, 89)}…` : t);
  // Change one line (text, or hide it with an empty text); only sends what changed.
  function set(item, text) {
    const hidden = !text;
    const title = hidden ? item.title : clip(text);
    if (item.title === title && !!item.hidden === hidden) return;
    item.title = title; item.hidden = hidden;
    systray?.sendAction({ type: "update-item", item }).catch(() => {});
  }

  return {
    // What the Discord status shows (from index.js).
    setStatus(text) { if (text) set(L.discord, `Discord: ${text}`); },
    // Stremio playing on the TV (from index.js), or null.
    setTv(text) { set(L.tv, text ? `On TV: ${text.replace(/^·\s*/, "")}` : ""); },
    // From stremplus.js: { downloads, vpn, addon, paused, icon, tooltip }.
    setStremPlus({ downloads, vpn, addon, paused, vpnButtons, icon, tooltip }) {
      set(L.downloads, downloads);
      set(L.vpn, vpn || "");
      set(L.addon, addon || "");
      const pauseTitle = paused ? "Resume downloads" : "Pause downloads";
      if (A.pause.title !== pauseTitle) { A.pause.title = pauseTitle; systray?.sendAction({ type: "update-item", item: A.pause }).catch(() => {}); }
      for (const it of [A.pauseOff, A.newServer]) if (!!it.hidden === !!vpnButtons) { it.hidden = !vpnButtons; systray?.sendAction({ type: "update-item", item: it }).catch(() => {}); }
      const state = icons[icon] ? icon : icons[String(icon || "").replace(/^tv-/, "")] ? String(icon).replace(/^tv-/, "") : "idle";
      const tip = clip(tooltip || "Strem+").slice(0, 120); // Windows cuts tray tooltips at 127 characters
      if (state !== iconState || tip !== menu.tooltip) {
        iconState = state; menu.icon = icons[state]; menu.tooltip = tip;
        systray?.sendAction({ type: "update-menu", menu }).catch(() => {});
      }
    },
    destroy() {
      if (!systray) return;
      try { systray.kill(false); } catch (_) {}
      systray = null;
    },
  };
}
