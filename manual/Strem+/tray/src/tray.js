import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { log } from "./log.js";
import { createSystrayTray } from "./tray-systray.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
// Icon names: "idle" / "downloading" / "paused" / "warn", each optionally "tv-..." (blue: Stremio is
// playing on the TV). Files: assets/stremplus[-tv][-dl|-paused|-warn].ico (made by make-icons.py).
const BADGE = { idle: "", downloading: "-dl", paused: "-paused", warn: "-warn" };
function iconPath(state) {
  const tv = /^tv-/.test(state || ""), badge = BADGE[String(state || "").replace(/^tv-/, "")] ?? "";
  const p = join(ROOT, "assets", `stremplus${tv ? "-tv" : ""}${badge}.ico`);
  return existsSync(p) ? p : join(ROOT, "assets", "stremplus.ico");
}

// The Strem+ tray icon, drawn by scripts/tray-host.ps1 (a Windows NotifyIcon, talked to over
// stdin/stdout). LEFT click opens the Strem+ panel (src/panel.js); RIGHT click shows a dark menu
// with the status lines and a few actions. The icon shows the state: purple ⬇ while downloading,
// grey ⏸ while paused, orange ! when something needs a look, and it turns blue while Stremio is
// playing on the TV (see stremplus.js).
// If the host can't start (no PowerShell, a policy blocks it...), the older systray2 tray is used
// instead (tray-systray.js: same lines and actions, plain menu, no left-click panel).
export async function createTray(handlers = {}) {
  const host = await startHost(handlers).catch((err) => { log.warn(`Tray host: ${err.message}`); return null; });
  if (host) return host;
  log.warn("Using the basic tray (no panel on left click).");
  return createSystrayTray(handlers);
}

function startHost(handlers) {
  return new Promise((resolve, reject) => {
    const script = join(ROOT, "scripts", "tray-host.ps1");
    if (!existsSync(script)) return reject(new Error("scripts\\tray-host.ps1 is missing"));
    const p = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, iconPath("idle")],
      { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let ready = false, errText = "";
    const timer = setTimeout(() => { if (!ready) { p.kill(); reject(new Error("didn't start within 20 s")); } }, 20_000);
    p.on("error", (err) => { clearTimeout(timer); reject(err); });
    p.stderr.on("data", (d) => { errText = (errText + d).slice(-600); });
    p.on("exit", (code) => {
      clearTimeout(timer);
      if (!ready) reject(new Error(`exited (${code}) ${errText.trim().split("\n").pop() || ""}`));
      else if (!stopping) log.warn(`Tray host stopped (${code}); the tray icon is gone until Strem+ restarts.`);
    });
    const send = (o) => { if (p.exitCode === null) p.stdin.write(JSON.stringify(o) + "\n"); };
    let stopping = false;

    // --- the menu (right click). Lines are rebuilt from this state and only sent when they change.
    const st = { downloads: "Downloads: checking…", tv: "", discord: "Discord: starting…", vpn: "", addon: "", paused: false, vpnButtons: false, vpnOffByPause: false };
    let sentMenu = "";
    const actions = {
      panel: () => handlers.onPanel?.(),
      openStremio: () => handlers.onOpenStremio?.(),
      pause: () => handlers.onTogglePause?.(),
      pauseOff: () => handlers.onPauseAndVpnOff?.(),
      newServer: () => handlers.onNewVpnServer?.(),
      folder: () => handlers.onOpenDownloads?.(),
      restartHelper: () => handlers.onRestartHelper?.(),
      helperLog: () => handlers.onOpenHelperLog?.(),
      config: () => handlers.onOpenConfig?.(),
      appFolder: () => handlers.onOpenFolder?.(),
      quit: () => handlers.onQuit?.(),
    };
    const clip = (t) => (t.length > 70 ? `${t.slice(0, 69)}…` : t);
    function pushMenu() {
      const status = [st.downloads, st.tv, st.discord, st.vpn, st.addon].filter(Boolean).map((t) => ({ title: clip(t), kind: "status" }));
      const items = [
        { title: "Strem+", kind: "header", bold: true },
        ...status,
        { sep: true },
        { id: "panel", title: "Open the Strem+ panel", bold: true },
        { id: "openStremio", title: "Open Stremio" },
        { id: "pause", title: st.paused ? (st.vpnOffByPause ? "Resume downloads (turns the VPN back on)" : "Resume downloads") : "Pause downloads" },
        ...(st.vpnButtons ? [
          { id: "pauseOff", title: st.paused ? "Turn off the VPN (downloads stay paused)" : "Pause downloads and turn off the VPN" },
          { id: "newServer", title: "Switch to a new VPN server" },
        ] : []),
        { sep: true },
        { id: "quit", title: "Quit Strem+" },
      ];
      const sig = JSON.stringify(items);
      if (sig !== sentMenu) { sentMenu = sig; send({ type: "menu", items }); }
    }

    let iconState = "idle", tooltip = "Strem+";
    createInterface({ input: p.stdout }).on("line", (line) => {
      let m; try { m = JSON.parse(line); } catch { return; }
      if (m.type === "ready" && !ready) {
        ready = true; clearTimeout(timer);
        pushMenu();
        log.debug("Tray host ready");
        resolve(api);
      } else if (m.type === "left") handlers.onPanel?.(m);
      else if (m.type === "click") { try { actions[m.id]?.(); } catch (err) { log.warn(`Tray action failed: ${err.message}`); } }
    });

    const api = {
      setStatus(text) { if (text) { st.discord = `Discord: ${text}`; pushMenu(); } },
      setTv(text) { st.tv = text ? `On TV: ${text.replace(/^·\s*/, "")}` : ""; pushMenu(); },
      setStremPlus({ downloads, vpn, addon, paused, vpnButtons, vpnOffByPause, icon, tooltip: tip }) {
        Object.assign(st, { downloads, vpn: vpn || "", addon: addon || "", paused: !!paused, vpnButtons: !!vpnButtons, vpnOffByPause: !!vpnOffByPause });
        pushMenu();
        const state = icon || "idle";
        if (state !== iconState) { iconState = state; send({ type: "icon", path: iconPath(state) }); }
        tip = tip || "Strem+";
        if (tip !== tooltip) { tooltip = tip; send({ type: "tooltip", text: tip }); }
      },
      destroy() { stopping = true; try { send({ type: "quit" }); p.stdin.end(); } catch (_) {} },
    };
  });
}
