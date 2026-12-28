// Strem+: the part of the tray app that isn't the Discord status.
//
// - Keeps the Strem+ helper (downloads, tracker stats and the shortcut, http://127.0.0.1:48760)
//   running from login: if it doesn't answer twice in a row, its start-hidden.vbs is run (at most
//   once a minute), so the TV's "Send to PC" requests work after a reboot without opening Stremio.
// - Reads the helper's /dl/state (every 3 s while something downloads, else every 10 s) and turns
//   it into the tray's lines, icon and tooltip.
// - Windows pop-ups when downloads finish and when a download arrives from the TV.
// - The tray's actions: pause/resume, "Pause downloads and turn off the VPN", "Switch to a new VPN
//   server", restart the helper, open the folder or the logs, open Stremio.
// - "Keep the Strem+ icon in my taskbar" off (trayStay): closes the app once nothing is going on.
// - "Use my Strem+ Discord status" off (customDiscord): tells index.js to leave Discord alone.
import { isStremioRunning } from "./stremioProcess.js";
import { spawn, execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.js";
import { log } from "./log.js";

const HELPER = "http://127.0.0.1:48760";
// The helper only takes POSTs from Stremio, or from a local program that sends this header and no
// Origin (a web page can't leave the Origin out).
const POST_HEADERS = { "x-strem-plus": "tray", "content-type": "text/plain" };
const ACTIVE = ["downloading", "queued", "waiting", "error"];
// What the VPN is doing, from the helper's vpnSession (the shortcut's session, or a tray VPN button).
const VPN_DOING = { connecting: "connecting", disconnecting: "disconnecting", switching: "finding a new server", "turning-off": "turning off" };

const openPath = (p) => execFile("explorer.exe", [p], () => {});

function bytes(b) {
  if (!b) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB"]; let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return `${b.toFixed(i >= 3 ? 2 : i ? 1 : 0)} ${u[i]}`;
}
function duration(s) {
  s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${m}m` : m ? `${m}m` : `${s}s`;
}

// A Windows notification. The toast XML goes in through an environment variable, so no title can
// break the PowerShell command. It shows as coming from "Windows PowerShell": a script can't
// register its own app name without installing a shortcut with an app ID.
function notify(title, body) {
  if (config.notify === false || process.platform !== "win32") return;
  const esc = (s) => String(s).replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" }[c]));
  const xml = `<toast><visual><binding template="ToastGeneric"><text>${esc(title)}</text><text>${esc(body)}</text></binding></visual></toast>`;
  const ps = "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null;" +
    "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null;" +
    "$x = New-Object Windows.Data.Xml.Dom.XmlDocument; $x.LoadXml($env:STREMPLUS_TOAST);" +
    "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show([Windows.UI.Notifications.ToastNotification]::new($x))";
  try {
    spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { windowsHide: true, stdio: "ignore", env: { ...process.env, STREMPLUS_TOAST: xml } })
      .on("error", () => {});
  } catch (_) {}
}

export function createStremPlus({ tray, root, isTvPlaying = () => false, quit = null }) {
  const startedAt = Date.now();
  let idleLooks = 0;
  const helperDir = config.helperDir || join(root, "..", "helper"); // next to this folder, in Strem+
  let state = null; // last /dl/state, or null when the helper isn't answering
  let misses = 0, lastStart = 0, prev = null, stopped = false, timer = null, noticeAt = Date.now();

  function startHelper(reason) {
    const vbs = join(helperDir, "start-hidden.vbs");
    if (!existsSync(vbs)) { log.warn(`Strem+ helper not found at ${helperDir} (set "helperDir" in config.json).`); return; }
    if (Date.now() - lastStart < 60_000) return;
    lastStart = Date.now();
    log.info(`Starting the Strem+ helper (${reason}).`);
    spawn("wscript.exe", [vbs], { detached: true, stdio: "ignore", windowsHide: true }).on("error", () => {}).unref();
  }

  // "connecting" / "disconnecting" / "switching" / "turning-off" while the VPN is being changed; null otherwise. The Strem+
  // shortcut's session (run by the helper) reports it in /dl/state (vpnSession).
  const vpnPhase = () => (VPN_DOING[state?.vpnSession] ? state.vpnSession : null);

  async function poll() {
    try {
      const r = await fetch(`${HELPER}/dl/state`, { signal: AbortSignal.timeout(15_000), cache: "no-store" });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      state = await r.json();
      misses = 0;
    } catch (_) {
      state = null;
      if (++misses >= 2) startHelper(misses === 2 ? "it wasn't running" : "it still isn't answering");
    }
    try { events(); render(); } catch (err) { log.warn(`Strem+ status: ${err.message}`); }
    if (stopped) return;
    if (await quitIfDone()) return;
    const busy = state?.items?.some((i) => i.status === "downloading");
    timer = setTimeout(poll, busy ? 3000 : 10_000);
  }

  // "Keep the Strem+ icon in the taskbar" switched off (the shortcut window; the helper reports it as
  // trayStay): quit once Stremio is closed and nothing is going on (no download running, no shortcut
  // session, nothing playing on the TV), after two looks in a row and never in the first minute (so it
  // has started the helper if it had to). The Strem+ shortcut starts it again next time.
  async function quitIfDone() {
    if (!quit || state?.trayStay !== false || Date.now() - startedAt < 60_000) { idleLooks = 0; return false; }
    const busy = state.items?.some((i) => i.status === "downloading") || (state.vpnSession && state.vpnSession !== "idle") || isTvPlaying() || (await isStremioRunning());
    idleLooks = busy ? 0 : idleLooks + 1;
    if (idleLooks < 2) return false;
    log.info("Stremio is closed and nothing is going on, and \"keep the Strem+ icon\" is off: closing.");
    quit("Stremio closed (keep the Strem+ icon is off)");
    return true;
  }

  // Pop-ups: downloads that finished since the last look, and new downloads from the TV.
  function events() {
    if (!state) return;
    const now = new Map(state.items.map((i) => [i.key, i]));
    if (prev) {
      const finished = state.items.filter((i) => i.status === "done" && ACTIVE.includes(prev.get(i.key)?.status));
      const fromTv = state.items.filter((i) => i.remote && !prev.has(i.key));
      if (finished.length === 1) notify("Download finished", finished[0].title);
      else if (finished.length > 1) notify(`${finished.length} downloads finished`, finished.map((i) => i.title).slice(0, 3).join(", ") + (finished.length > 3 ? "…" : ""));
      if (fromTv.length) notify(fromTv.length === 1 ? "Download from your TV" : `${fromTv.length} downloads from your TV`,
        `${fromTv.map((i) => i.title).slice(0, 3).join(", ")}${fromTv.length > 3 ? "…" : ""}${state.paused ? " (downloads are paused)" : ""}`);
    }
    prev = new Map([...now].map(([k, i]) => [k, { status: i.status }]));
    // How a VPN button went ("on a new server", "didn't come back"...).
    const n = state.vpnControl?.notice;
    if (n?.at > noticeAt) { noticeAt = n.at; notify(n.ok ? "Strem+ VPN" : "Strem+ VPN: needs a look", n.text); }
  }

  function render() {
    if (!state) {
      tray.setStremPlus({ downloads: "Downloads helper isn't running (starting it…)", icon: (isTvPlaying() ? "tv-" : "") + (misses >= 2 ? "warn" : "idle"), tooltip: "Strem+ · downloads helper not running" });
      return;
    }
    const items = state.items || [];
    const running = items.filter((i) => i.status === "downloading");
    const waiting = items.filter((i) => ["queued", "waiting", "error"].includes(i.status));
    const speed = running.reduce((a, i) => a + (i.speed || 0), 0);
    const left = [...running, ...waiting].reduce((a, i) => a + Math.max(0, (i.size || 0) - (i.done || 0)), 0);
    const vpnBlocked = state.requireVpn && !state.vpn && waiting.some((i) => i.infoHash && /VPN/.test(i.error || ""));
    const addonBad = state.remote?.enabled && Date.now() - (state.remote.lastOk || 0) > 90_000;

    let downloads;
    if (state.paused) downloads = `Downloads paused${waiting.length ? ` · ${waiting.length} waiting` : ""}`;
    else if (running.length) downloads = `${running.length} downloading · ${bytes(speed)}/s${speed && left ? ` · ${duration(left / speed)} left` : ""}${waiting.length ? ` · ${waiting.length} more queued` : ""}`;
    else if (waiting.length) downloads = `${waiting.length} waiting: ${(waiting[0].error || "queued").replace(/\s*\(.*\)$/, "")}`;
    else downloads = "No downloads";

    const phase = vpnPhase(), vc = state.vpnControl || {};
    const vpn = phase ? `VPN: ${VPN_DOING[phase]}…` : vc.offByPause && !state.vpn ? "VPN: off (resume downloads to turn it back on)"
      : state.requireVpn ? `VPN: ${state.vpn ? "connected" : "off (torrent downloads wait for it)"}` : "";
    const addon = state.remote?.enabled ? `TV add-on: ${addonBad ? state.remote.lastError || "not reached" : "connected"}` : "";
    // Blue icon while Stremio plays on the TV; the badge says what downloads are doing.
    const icon = (isTvPlaying() ? "tv-" : "") + (vpnBlocked && !phase || addonBad ? "warn" : state.paused ? "paused" : running.length ? "downloading" : "idle");
    const tooltip = phase ? `Strem+ · VPN ${VPN_DOING[phase]}…` : state.paused ? "Strem+ · downloads paused"
      : running.length ? `Strem+ · ${running.length} downloading · ${bytes(speed)}/s`
      : vpnBlocked ? "Strem+ · downloads waiting for the VPN"
      : waiting.length ? `Strem+ · ${waiting.length} waiting` : "Strem+";
    // The VPN buttons: only when Strem+ can switch this VPN, it's on, and nothing is changing it.
    const vpnButtons = !!(vc.auto && state.vpn && !phase);
    tray.setStremPlus({ downloads, vpn, addon, paused: !!state.paused, vpnButtons, vpnOffByPause: !!vc.offByPause, icon, tooltip });
  }

  async function post(path, body) {
    const r = await fetch(HELPER + path, { method: "POST", headers: POST_HEADERS, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }
  const refreshSoon = () => { clearTimeout(timer); timer = setTimeout(poll, 500); };

  poll();
  return {
    // For the panel: the helper's numbers, trimmed to what the panel shows.
    snapshot() {
      if (!state) return { helper: false, helperStarting: misses >= 2 };
      const vc = state.vpnControl || {};
      const pick = (i) => ({ key: i.key, title: i.title, type: i.type, metaId: i.metaId || String(i.videoId || "").split(":")[0], quality: i.quality,
        status: i.status, error: i.error, size: i.size, done: i.done, speed: i.speed, remote: !!i.remote, from: i.from, finishedAt: i.finishedAt, fileType: i.fileType });
      const items = state.items || [];
      const running = items.filter((i) => i.status === "downloading");
      const waiting = items.filter((i) => ["queued", "waiting", "error"].includes(i.status));
      const finished = items.filter((i) => i.status === "done" && i.finishedAt && Date.now() - i.finishedAt < 24 * 3600_000).sort((a, b) => b.finishedAt - a.finishedAt);
      return {
        helper: true, tvAddon: !!state.remote?.enabled, paused: !!state.paused, requireVpn: !!state.requireVpn, vpn: !!state.vpn, vpnPhase: vpnPhase(), vpnDoing: VPN_DOING[vpnPhase()] || "", vpnApp: vc.app || "VPN", vpnAuto: !!vc.auto, vpnOffByPause: !!vc.offByPause, folder: state.folder, free: state.free, engineUp: state.engineUp,
        remote: state.remote ? { enabled: !!state.remote.enabled, ok: Date.now() - (state.remote.lastOk || 0) < 90_000, error: state.remote.lastError || "" } : null,
        running: running.map(pick), waiting: waiting.slice(0, 6).map(pick), waitingCount: waiting.length,
        finished: finished.slice(0, 3).map(pick), readyCount: items.filter((i) => i.status === "done").length,
        speed: running.reduce((a, i) => a + (i.speed || 0), 0),
        left: [...running, ...waiting].reduce((a, i) => a + Math.max(0, (i.size || 0) - (i.done || 0)), 0),
      };
    },
    async setPaused(on) {
      try { await post("/dl/settings", { paused: !!on }); log.info(on ? "Downloads paused from Strem+." : "Downloads resumed from Strem+."); }
      catch (err) { log.warn(`Couldn't ${on ? "pause" : "resume"} downloads: ${err.message}`); }
      refreshSoon();
    },
    async togglePause() {
      try { await post("/dl/settings", { paused: !state?.paused }); log.info(state?.paused ? "Downloads resumed from the tray." : "Downloads paused from the tray."); }
      catch (err) { log.warn(`Couldn't ${state?.paused ? "resume" : "pause"} downloads: ${err.message}`); }
      refreshSoon();
    },
    // "Pause downloads and turn off the VPN" / "Switch to a new VPN server": the helper answers at once
    // and does the rest; vpnSession shows it working and vpnControl.notice brings a pop-up at the end.
    async pauseAndVpnOff() {
      try { const r = await post("/vpn/pause-off", {}); log.info("Pause downloads and turn off the VPN (from Strem+)."); if (r.error) notify("Strem+ VPN", r.error); }
      catch (err) { log.warn(`Couldn't pause and turn off the VPN: ${err.message}`); }
      refreshSoon();
    },
    async newVpnServer() {
      try { const r = await post("/vpn/new-server", {}); if (!r.ok) notify("Strem+ VPN", r.error); else log.info("Switching to a new VPN server (from Strem+)."); }
      catch (err) { log.warn(`Couldn't switch the VPN server: ${err.message}`); }
      refreshSoon();
    },
    async restartHelper() {
      // Ending it is enough: its start-hidden.vbs starts it again after 5 s (it only stops on a clean exit).
      try {
        const { pid } = await (await fetch(`${HELPER}/health`, { signal: AbortSignal.timeout(5000) })).json();
        if (!pid) throw new Error("this helper is too old to say its process ID");
        execFile("taskkill.exe", ["/PID", String(pid), "/F"], () => {});
        log.info(`Restarting the Strem+ helper (ended PID ${pid}).`);
      } catch (err) {
        log.warn(`Restart helper: ${err.message}`);
        startHelper("restart asked from the tray");
      }
      refreshSoon();
    },
    openDownloads() { if (state?.folder) openPath(state.folder); else openPath(helperDir); },
    openHelperLog() { openPath(join(helperDir, "helper.log")); },
    // The Strem+ shortcut (the helper's launch-stremio.vbs: VPN, extras, brings an open Stremio to the
    // front); else Stremio Enhanced itself.
    openStremio() {
      const vbs = join(helperDir, "launch-stremio.vbs");
      const exe = config.stremioExe || join(root, "..", "..", "Stremio_Enhanced", "Stremio Enhanced.exe");
      if (existsSync(vbs)) spawn("wscript.exe", [vbs], { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
      else if (existsSync(exe)) spawn(exe, ["--remote-debugging-port=9222", "--remote-allow-origins=*"], { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
      else log.warn("Couldn't find the Strem+ shortcut's script or Stremio Enhanced.");
    },
    // "Use my Strem+ Discord status" (the shortcut window): false = leave Discord alone. Unknown
    // (helper not answering yet) counts as on.
    discordOn() { return state?.customDiscord !== false; },
    stop() { stopped = true; clearTimeout(timer); },
  };
}
