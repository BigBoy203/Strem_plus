// vpn.mjs: the Strem+ shortcut and everything it does around Stremio (part of the Strem+ helper).
//
// THE SHORTCUT. "Strem+" on the desktop, in the Start menu (and pinned to the taskbar) runs
// launch-stremio.vbs, which asks this helper (POST /vpn/launch) to run a *session*:
//   VPN on (if "Turn my VPN on and off") -> copy Stremio Enhanced's own updates over (before-launch.json)
//   -> F11 patch + fullscreen prep -> streaming server with our FFmpeg (Dolby fix)
//   -> open Stremio Enhanced (debug port for the Discord status) -> wait for it to close
//   -> keep going while downloads finish -> stop the streaming server -> VPN off -> close the VPN app.
// If the VPN isn't installed, doesn't connect, or is one Strem+ can't switch on and is off, it asks
// first: try again, continue without it, or cancel (askWithoutVpn, strem-plus-vpn-ask.ps1).
// Every step is a setting (DEFAULTS below), changed in the "Strem+ desktop shortcut" window on
// DownloadAhead's Downloads page. Settings are read on every click, so an existing shortcut follows
// them; its icon is purple when it handles the VPN, green when not (retintShortcuts).
//
// BACKGROUND DOWNLOADS. When downloads sent from the TV add-on are waiting and Stremio is closed,
// downloads.mjs calls background(): VPN on, only the streaming server, both off once they're done.
//
// VPN APPS. Detecting a VPN works with any VPN (downloads.mjs, vpnUp()), so "only download when the
// VPN is on" protects every VPN. Turning it on and off only works with apps that have a command-line
// tool on Windows: NordVPN (NordVPN.exe -c/-d), Mullvad (mullvad.exe), Private Internet Access
// (piactl.exe), Windscribe (windscribe-cli.exe), newer ExpressVPN (expressvpnctl.exe). Proton VPN,
// Surfshark, CyberGhost... have none ("open the app and wait for you" was tried and dropped,
// 2026-12-17). Only NordVPN has been tested; the others follow their tools' docs.
// The app is chosen in DownloadAhead's settings ("Your VPN app"), which sends it here.
//
// ENDPOINTS (POSTs need the Stremio origin or the x-strem-plus header, see downloads.mjs):
//   GET  /vpn/state                 settings, the chosen app, whether it's on, the session's phase
//   POST /vpn/settings {...}        change settings (the keys in DEFAULTS)
//   POST /vpn/connect, /vpn/disconnect {closeApp}   "Turn on now" / "Turn off now"
//   POST /vpn/launch {vpn?}         a shortcut click (vpn: false = an old "novpn" shortcut)
//   POST /vpn/make-button           create the "Strem+" shortcuts
//   POST /vpn/new-server            reconnect to a different server (a stale one: downloads stuck)
//   POST /vpn/pause-off             pause downloads, stop the streaming server (Stremio closed) and turn
//                                   the VPN off; resuming downloads turns it all back on (resumed())
//   (both answer at once; GET /dl/state's vpnSession says "switching" / "turning-off" while they work,
//   and vpnNotice says how it went)
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { spawn, execFile } from "node:child_process";

// Written to helper.log next to this file (the helper runs with no console, so console.log is lost).
let LOG_FILE = null;
const log = (msg) => { const line = `${new Date().toISOString()}  vpn: ${msg}`; console.log(line); try { if (LOG_FILE) fs.appendFileSync(LOG_FILE, line + "\n"); } catch {} };
const PF = process.env.ProgramFiles || "C:\\Program Files";
const PF86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
const LOCAL = process.env.LOCALAPPDATA || "";
const first = (list) => list.find((p) => p && fs.existsSync(p)) || null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function run(exe, args, timeout = 30_000) {
  log(`run ${path.basename(exe)} ${args.join(" ")}`);
  return new Promise((resolve) => {
    execFile(exe, args, { windowsHide: true, timeout }, (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout || "") + String(stderr || "") }));
  });
}
function processRunning(names) {
  return new Promise((resolve) => {
    execFile("tasklist.exe", ["/FO", "CSV", "/NH"], { windowsHide: true }, (err, out) => {
      const have = new Set(String(out || "").split(/\r?\n/).map((l) => l.split(",")[0]?.replace(/"/g, "").toLowerCase()));
      resolve(names.some((n) => have.has(n.toLowerCase().replace(/(\.exe)?$/, ".exe"))));
    });
  });
}
const killProcesses = (names) => Promise.all(names.map((n) => run("taskkill.exe", ["/IM", n.replace(/(\.exe)?$/, ".exe"), "/F"], 10_000)));
const startDetached = (exe, args = [], { hidden = false } = {}) => { log(`start ${path.basename(exe)} ${args.join(" ")}`); try { spawn(exe, args, { detached: true, stdio: "ignore", windowsHide: hidden }).on("error", () => {}).unref(); return true; } catch { return false; } };

// Every VPN app we know. `cli` = the command-line tool (auto on/off), `app` = the program to open,
// `procs` = its window's process names (closed when done), `server` = what the location box means,
// `get` = its official download page (offered when it isn't installed).
const APPS = {
  nordvpn: {
    name: "NordVPN", get: "https://nordvpn.com/download/windows/", cli: () => first([path.join(PF, "NordVPN", "NordVPN.exe")]), app: () => first([path.join(PF, "NordVPN", "NordVPN.exe")]), procs: ["NordVPN"],
    server: { label: "Server group", placeholder: "P2P", fallback: "P2P", hint: "Keep P2P: NordVPN blocks torrents on its other servers (0 or 1 peers)." },
    // The app must be running first, or it drops -c; the command is re-sent until the tunnel is up.
    // name: one server ("United States #14220", from pick()) for the first tries, then the group.
    async connect(cli, server, isUp, name) {
      hideWindowsOf("NordVPN", 45_000);
      // Started hidden (SW_HIDE) so neither its splash screen nor its window shows; --auto-start opens it to the tray.
      if (!(await processRunning(this.procs))) { startDetached(cli, ["--auto-start"], { hidden: true }); await sleep(6000); }
      for (let i = 0; i < 7 && !(await isUp(true)); i++) { startDetached(cli, name && i < 3 ? ["-c", "-n", name] : ["-c", "-g", server || "P2P"]); await waitFor(() => isUp(true), 6000); }
    },
    // "New VPN server": NordVPN's -g P2P picks its recommended server, which is often the stale one
    // again, so ask NordVPN's public server list (the same one its app uses; nothing about the user is
    // sent) for P2P servers near the current one and take the least loaded one not used lately.
    // Only for the P2P group; any other group just reconnects (null).
    async pick(server, avoid) {
      if (server && !/^p2p$/i.test(server.trim())) return null;
      const get = async (u) => (await fetch(u, { signal: AbortSignal.timeout(10_000), headers: { "user-agent": "strem-plus-helper" } })).json();
      const [me, list] = await Promise.all([
        get("https://api.nordvpn.com/v1/helpers/ips/insights").catch(() => ({})),
        get("https://api.nordvpn.com/v1/servers/recommendations?filters[servers_groups][identifier]=legacy_p2p&limit=15&fields[servers.name]=1&fields[servers.station]=1&fields[servers.load]=1"),
      ]);
      const ok = (Array.isArray(list) ? list : []).filter((x) => x?.name && x.station !== me.ip && !avoid.includes(x.name));
      return ok.sort((a, b) => (a.load || 0) - (b.load || 0))[0]?.name || null;
    },
    async disconnect(cli, isUp) { hideWindowsOf("NordVPN", 20_000); for (let i = 0; i < 5 && (await isUp(true)); i++) { startDetached(cli, ["-d"]); await waitFor(async () => !(await isUp(true)), 6000); } },
  },
  mullvad: {
    name: "Mullvad", get: "https://mullvad.net/en/download/vpn/windows", cli: () => first([path.join(PF, "Mullvad VPN", "resources", "mullvad.exe")]), app: () => first([path.join(PF, "Mullvad VPN", "Mullvad VPN.exe")]), procs: ["Mullvad VPN"],
    server: { label: "Location", placeholder: "e.g. us, se, us nyc", fallback: "", hint: "A country code (and optionally a city code). Leave empty for Mullvad's own choice." },
    async connect(cli, server) { if (server) await run(cli, ["relay", "set", "location", ...server.trim().split(/[\s-]+/)]); await run(cli, ["connect"]); },
    async disconnect(cli) { await run(cli, ["disconnect"]); },
    async reconnect(cli) { await run(cli, ["reconnect"]); }, // picks a new relay in the same location
  },
  pia: {
    name: "Private Internet Access", get: "https://www.privateinternetaccess.com/download", cli: () => first([path.join(PF, "Private Internet Access", "piactl.exe")]), app: () => first([path.join(PF, "Private Internet Access", "pia-client.exe")]), procs: ["pia-client"],
    server: { label: "Region", placeholder: "auto", fallback: "", hint: "A PIA region name (piactl get regions lists them). Leave empty for automatic." },
    async connect(cli, server) { await run(cli, ["background", "enable"]); if (server) await run(cli, ["set", "region", server.trim()]); await run(cli, ["connect"]); },
    async disconnect(cli) { await run(cli, ["disconnect"]); },
  },
  windscribe: {
    name: "Windscribe", get: "https://windscribe.com/download", cli: () => first([path.join(PF, "Windscribe", "windscribe-cli.exe")]), app: () => first([path.join(PF, "Windscribe", "Windscribe.exe")]), procs: ["Windscribe"],
    server: { label: "Location", placeholder: "best", fallback: "", hint: "A Windscribe location name, or empty for the best one." },
    async connect(cli, server) {
      if (!(await processRunning(this.procs))) { const a = this.app(); if (a) startDetached(a); await sleep(6000); }
      await run(cli, ["connect", ...(server ? [server.trim()] : [])], 60_000);
    },
    async disconnect(cli) { await run(cli, ["disconnect"]); },
  },
  expressvpn: {
    name: "ExpressVPN", get: "https://www.expressvpn.com/vpn-download/vpn-windows", cli: () => first([path.join(PF, "ExpressVPN", "expressvpnctl.exe"), path.join(PF86, "ExpressVPN", "expressvpnctl.exe"), path.join(PF, "ExpressVPN", "services", "expressvpnctl.exe")]),
    app: () => first([path.join(PF86, "ExpressVPN", "expressvpn-ui", "ExpressVPN.exe"), path.join(PF, "ExpressVPN", "ExpressVPN.exe"), path.join(PF86, "ExpressVPN", "ExpressVPN.exe")]), procs: ["ExpressVPN"],
    server: { label: "Location", placeholder: "smart", fallback: "", hint: "Only newer ExpressVPN versions have the command tool this needs." },
    async connect(cli, server) { await run(cli, ["connect", ...(server ? [server.trim()] : [])], 60_000); },
    async disconnect(cli) { await run(cli, ["disconnect"]); },
  },
};
// Any other VPN (or none): Strem+ can see that it's on (downloads.mjs, vpnUp()), but not switch it.
const OTHER = { name: "your VPN", procs: [], server: null };
const app = (id) => APPS[id] || OTHER;
async function waitFor(check, ms, step = 1000) { const end = Date.now() + ms; while (Date.now() < end) { if (await check()) return true; await sleep(step); } return !!(await check()); }

// The settings (state.vpnSetup in downloads.json; a missing key means its default here).
const DEFAULTS = {
  // VPN
  app: "auto",            // nordvpn | mullvad | pia | windscribe | expressvpn | auto (the first installed)
  server: "",             // server group or location for that app (NordVPN: empty = P2P)
  useVpn: true,           // the shortcut turns the VPN on and off ("Turn my VPN on and off")
  autoConnect: true,      // (no switch) a session may turn the VPN on at all
  askIfVpnFails: true,    // ask before opening Stremio without a VPN (askWithoutVpn below)
  autoDisconnect: true,   // turn it off at the end (only a VPN the session turned on)
  closeApp: true,         // and close the VPN app
  warnIfStillOn: true,    // a message box when it won't turn off
  autoSwitch: true,       // (no switch) move to another server when every download stands still (downloads.mjs stuckTick)
  reconnect: true,        // reconnect if it drops while downloads finish (Stremio closed)
  nordLoginOff: true,     // keep NordVPN's hidden "start at login" task off
  // When Stremio opens
  ownServer: true,        // streaming server with the helper's FFmpeg ("Fix silent Dolby audio")
  fullscreen: true,       // F11 patch + open fullscreen (fullscreen-stremio.ps1)
  debugPort: true,        // "Use my Strem+ Discord status": the debug port; also tells the tray app and
                          //   DownloadAhead (customDiscord in /dl/state) which Discord status to use
  restartServer: true,    // restart a streaming server left running with Stremio closed ("Fresh start")
  stremioExe: "",         // which Stremio Enhanced to open (empty = the one found)
  // Downloads
  keepForDownloads: true, // keep the server (and VPN) on after Stremio closes, until downloads finish
  waitTv: true,           // check the TV add-on once more before ending
  background: true,       // download TV requests while Stremio is closed (background())
  // The Strem+ tray app
  trayStay: true,         // false = it quits once Stremio is closed and nothing is going on
};
const SE = ["Stremio Enhanced"];
const APPDATA = process.env.APPDATA || "";
const SERVICE_DIR = path.join(LOCAL, "Programs", "StremioService");

const portOpen = (port) => new Promise((resolve) => {
  const s = net.connect({ host: "127.0.0.1", port, timeout: 1500 }, () => { s.destroy(); resolve(true); });
  s.on("error", () => resolve(false)); s.on("timeout", () => { s.destroy(); resolve(false); });
});

// NordVPN pops its window up on every -c / -d. For `ms`, hide its visible, titled windows the moment
// they appear (checked every 50 ms) and send them back to the tray (WM_CLOSE only hides them; the VPN
// stays up).
function hideWindowsOf(proc, ms) {
  const ps = `Add-Type -Namespace SP -Name W -MemberDefinition @'
public delegate bool EnumProc(System.IntPtr h, System.IntPtr l);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, System.IntPtr l);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint pid);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool IsWindowVisible(System.IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern int GetWindowTextLength(System.IntPtr h);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool PostMessage(System.IntPtr h, uint m, System.IntPtr w, System.IntPtr l);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h, int cmd);
'@
$end = (Get-Date).AddMilliseconds(${Number(ms) || 30000})
while ((Get-Date) -lt $end) {
  $ids = @(Get-Process '${proc}' -ErrorAction SilentlyContinue | ForEach-Object { [uint32]$_.Id })
  if ($ids) {
    $found = New-Object System.Collections.ArrayList
    $cb = [SP.W+EnumProc]{ param($h, $l); $p = [uint32]0; [void][SP.W]::GetWindowThreadProcessId($h, [ref]$p)
      if ($ids -contains $p -and [SP.W]::IsWindowVisible($h) -and [SP.W]::GetWindowTextLength($h) -gt 0) { [void]$found.Add($h) }; $true }
    [void][SP.W]::EnumWindows($cb, [IntPtr]::Zero)
    # Hide it at once (0 = SW_HIDE), then close it, which sends it to the tray (the VPN stays up).
    foreach ($h in $found) { [void][SP.W]::ShowWindow($h, 0); [void][SP.W]::PostMessage($h, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) }
  }
  Start-Sleep -Milliseconds 50
}`;
  // Not detached: a detached console program gets its own (visible) console window on Windows.
  try { spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { windowsHide: true, stdio: "ignore" }).on("error", () => {}); } catch {}
}

// A message box (the helper has no window): strem-plus-msg.vbs, always on top. Resolves to its
// exit code: 6 = Yes, 7 = No, 1 = OK. An unanswered question counts as No after 10 minutes.
function message(here, kind, title, text) {
  log(`message (${kind}): ${text.replace(/\n/g, " ")}`);
  return new Promise((resolve) => {
    const p = spawn("wscript.exe", [path.join(here, "strem-plus-msg.vbs"), kind, title, text.replace(/\n/g, "\\n").replace(/"/g, "'")], { windowsHide: false, stdio: "ignore" });
    const t = setTimeout(() => { try { p.kill(); } catch {} resolve(7); }, 10 * 60_000);
    p.on("error", () => { clearTimeout(t); resolve(kind === "ask" ? 6 : 1); });
    p.on("exit", (code) => { clearTimeout(t); resolve(code ?? 7); });
  });
}
// The VPN isn't on and the button was clicked: strem-plus-vpn-ask.ps1 asks what to do. kind: "missing"
// (the app isn't installed), "failed" (it didn't connect) or "off" (a VPN Strem+ can't switch on).
// Resolves to "retry", "without" or "cancel", or "up" if the VPN came on while it was showing (the
// window then closes by itself). Unanswered for 10 minutes = cancel.
function askWithoutVpn(here, kind, app, downloadsWait, isUp) {
  log(`asking what to do: the VPN isn't on (${kind}${app ? ", " + app.name : ""})`);
  return new Promise((resolve) => {
    let done = false, poll, timer;
    const end = (answer) => { if (done) return; done = true; clearInterval(poll); clearTimeout(timer); try { p.kill(); } catch {} log(`answer: ${answer}`); resolve(answer); };
    // If the window can't be shown, the plain message box asks instead.
    const plain = async () => { if (done) return; done = true; clearInterval(poll); clearTimeout(timer); resolve((await message(here, "ask", "Strem+", "Your VPN isn't on.\n\nOpen Stremio without it?")) === 6 ? "without" : "cancel"); };
    const p = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(here, "strem-plus-vpn-ask.ps1"), "-Kind", kind,
      ...(app ? ["-Name", app.name, "-Url", app.get] : []), ...(downloadsWait ? ["-DownloadsWait"] : [])], { windowsHide: true, stdio: "ignore" });
    p.on("error", plain);
    p.on("exit", (code) => { const answer = { 20: "retry", 21: "without", 22: "cancel" }[code]; if (answer) end(answer); else plain(); });
    poll = setInterval(async () => { if (await isUp()) end("up"); }, 3000);
    timer = setTimeout(() => end("cancel"), 10 * 60_000);
  });
}
// NordVPN's "launch on startup" is a hidden scheduled task, not a Startup app, so Task Manager can't
// turn it off, and after a crash it reconnects at login by itself, which once left a
// whole PC on the VPN all day (2026-12-16). The shortcut turns NordVPN on when Stremio needs it, so keep it off.
async function nordLoginTaskOff() {
  const r = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "$t = Get-ScheduledTask -TaskName 'NordVPN scheduled start' -ErrorAction SilentlyContinue; if ($t -and $t.State -ne 'Disabled') { try { $t | Disable-ScheduledTask -ErrorAction Stop | Out-Null; 'turned off' } catch { 'could not turn it off: ' + $_.Exception.Message } }"], 20_000);
  if (r.out.trim()) log(`NordVPN's start-at-login task: ${r.out.trim()}`);
}

// Wait until the internet answers through the new tunnel (started too early, Stremio's tracker
// requests once got 0 peers for a whole session).
async function tunnelAnswering(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { await fetch("https://1.1.1.1", { signal: AbortSignal.timeout(3000) }); return true; } catch { await sleep(1000); }
  }
  return false;
}

export function createVpn({ getState, save, vpnUp, pendingCount, pause = () => {}, retryNow = () => {}, pollRemote = async () => {}, here, ffmpeg }) {
  LOG_FILE = path.join(here, "helper.log");
  const setup = () => ({ ...DEFAULTS, ...(getState().vpnSetup || {}) });
  const installed = () => Object.entries(APPS).filter(([, a]) => a.cli()).map(([id]) => id);
  const chosenId = () => { const s = setup(); return APPS[s.app] ? s.app : installed()[0] || ""; };
  const isAuto = (id) => !!APPS[id]?.cli?.();
  // May Strem+ switch it here? Not when an app is on the PC but wasn't chosen and "Turn my VPN on and off"
  // is off: then the VPN in use is another one, turned on by hand.
  const mayControl = () => isAuto(chosenId()) && (!!APPS[setup().app] || setup().useVpn !== false);
  const up = (fresh) => vpnUp(fresh);
  let session = { phase: "idle", at: 0, note: "", owned: false };
  const phase = (p, note = "") => { const same = session.phase === p && session.note === note; session = { ...session, phase: p, at: Date.now(), note }; if (!same) log(`session: ${p}${note ? " (" + note + ")" : ""}`); };
  // The tray's VPN buttons: busy = "switching" / "turning-off" / "connecting" while one works (shown
  // instead of the session's phase); notice = how it went, for a pop-up ({ at, ok, text }).
  let busy = null, notice = null;
  const tell = (ok, text) => { notice = { at: Date.now(), ok, text }; log(text); };

  // The Stremio Enhanced to open: the setting, the one that was running when the button was made,
  // or the normal install folder.
  function stremioExe() {
    return first([setup().stremioExe, path.join(LOCAL, "Programs", "stremio-enhanced", "Stremio Enhanced.exe"), path.join(PF, "Stremio Enhanced", "Stremio Enhanced.exe")]);
  }
  function runningStremioPath() {
    return new Promise((resolve) => execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "(Get-Process 'Stremio Enhanced' -ErrorAction SilentlyContinue | Select-Object -First 1).Path"],
      { windowsHide: true, timeout: 15_000 }, (err, out) => resolve(String(out || "").trim() || null)));
  }

  async function connect() {
    const id = chosenId(), a = app(id);
    if (await up(true)) return { ok: true, already: true };
    if (!isAuto(id)) return { ok: false, error: id ? `${a.name} isn't installed on this PC (or its command tool is missing).` : "Strem+ can't turn this VPN on: use its own app." };
    await a.connect(a.cli(), setup().server || a.server?.fallback || "", up);
    const ok = await waitFor(() => up(true), 45_000, 1500);
    log(`connect ${a.name}: ${ok ? "up" : "not up after 45 s"}`);
    return ok ? { ok: true } : { ok: false, error: `${a.name} didn't connect within a minute.` };
  }
  async function disconnect({ closeApp } = {}) {
    const id = chosenId(), a = app(id);
    if (!isAuto(id)) return { ok: false, error: id ? `${a.name} isn't installed on this PC.` : "Strem+ can't turn this VPN off: use its own app." };
    await a.disconnect(a.cli(), up);
    const off = await waitFor(async () => !(await up(true)), 20_000, 1500); // true once it's off
    log(`disconnect ${a.name}: ${off ? "off" : "still up"}`);
    if (off && closeApp && a.procs.length) await killProcesses(a.procs);
    return off ? { ok: true } : { ok: false, error: `${a.name} is still connected.` };
  }

  // ---- What the button does besides the VPN.
  const serviceReady = () => fs.existsSync(path.join(SERVICE_DIR, "server.js")) && fs.existsSync(path.join(SERVICE_DIR, "stremio-runtime.exe"));
  const canOwnServer = () => serviceReady() && !!ffmpeg;
  // Enhanced 1.3.1+ "close to system tray" is on by default: the X only hides the window, so the
  // session would never see Stremio close and the VPN would stay on. Enhanced reads this at startup.
  function closeToTrayOff() {
    const f = path.join(APPDATA, "stremio-enhanced", "tray-settings.json");
    try { if (JSON.parse(fs.readFileSync(f, "utf8")).closeToTray === false) return; } catch {}
    try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, '{ "closeToTray": false }'); log("turned off Stremio Enhanced's close to tray"); } catch {}
  }
  // Stremio's streaming server (server.js from Stremio Service) with a working FFmpeg, so Dolby
  // audio plays. Returns true when it's ours and running (then Stremio opens with --no-stremio-server).
  // fallback: with no FFmpeg (or Dolby fix off), start Stremio Service instead (used when Stremio is
  // closed, so Stremio can't start it itself).
  async function startServer({ fallback = false, own = true } = {}) {
    if (await portOpen(11470)) return false;
    if (!own || !canOwnServer()) {
      const svc = path.join(SERVICE_DIR, "stremio-service.exe");
      if (!fallback || !fs.existsSync(svc)) return false;
      startDetached(svc, [], { hidden: true });
      return waitFor(() => portOpen(11470), 20_000, 500);
    }
    await killProcesses(["stremio-service", "stremio-runtime"]); // a dead leftover would hold the port
    // stremio-runtime is a console program and must outlive this helper, so it's started through
    // Start-Process -WindowStyle Hidden (spawn's "detached" gives it a visible console window).
    const q = (x) => "'" + String(x).replace(/'/g, "''") + "'";
    const args = [path.join(SERVICE_DIR, "server.js"), "--ffmpeg", ffmpeg.ffmpeg, "--ffprobe", ffmpeg.ffprobe].map((a) => q('"' + a + '"')).join(",");
    await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      `Start-Process -WindowStyle Hidden -FilePath ${q(path.join(SERVICE_DIR, "stremio-runtime.exe"))} -WorkingDirectory ${q(SERVICE_DIR)} -ArgumentList ${args}`], 20_000);
    return waitFor(() => portOpen(11470), 15_000, 500);
  }
  const stopServer = () => killProcesses(["stremio-runtime", "stremio-service"]);
  // Fullscreen: patch F11 to open the player's own fullscreen (so its
  // button and Esc leave it; patch-fullscreen.mjs, needs Stremio closed, keeps app.asar.orig), and
  // clear a saved "fullscreen" window state, which opens Stremio blank and stuck. The F11 press
  // itself comes from fullscreen-stremio.ps1, started by the button.
  async function prepareFullscreen(exe) {
    const patch = path.join(here, "patch-fullscreen.mjs");
    if (fs.existsSync(patch)) {
      const r = await run(process.execPath, [patch, path.dirname(exe)], 60_000);
      log(`F11 patch: ${r.out.trim().split("\n").pop() || (r.ok ? "ok" : "failed")}`);
    }
    const f = path.join(APPDATA, "stremio-enhanced", "window-state.json");
    try {
      const w = JSON.parse(fs.readFileSync(f, "utf8"));
      if (w.isFullScreen) { w.isFullScreen = false; w.isMaximized = true; fs.writeFileSync(f, JSON.stringify(w)); log("cleared Enhanced's saved fullscreen state"); }
    } catch {}
  }
  // A session that connected the VPN is remembered in downloads.json, so if the helper is restarted
  // (or crashes) mid-session, the next start takes it over and still turns the VPN off at the end.
  const remember = (owned) => { if (owned) getState().vpnSession = { owned: true, at: Date.now() }; else delete getState().vpnSession; save(); };

  // The button's session (POST /vpn/launch from launch-stremio.vbs).
  // starting = from the click until Stremio is open (the question about the VPN can wait minutes for
  // an answer): another click in between is ignored.
  let running = false, starting = false;
  // The Strem+ tray app (the "taskbar helper": Discord status, tray icon and panel, and it keeps this
  // helper running). Started by both buttons when it's installed next to this helper's folder and
  // isn't running (it holds 127.0.0.1:48757 while it runs).
  async function startTrayApp() {
    const vbs = first([setup().trayApp, path.join(here, "..", "tray", "scripts", "start-hidden.vbs")]);
    if (!vbs || (await portOpen(48757))) return;
    log("starting the Strem+ tray app");
    startDetached("wscript.exe", [vbs]);
  }

  // A streaming server left running with Stremio closed (Stremio Service from login, or a leftover)
  // has no working FFmpeg, and its torrent connections may predate the VPN (that once gave 0 peers
  // for a whole session), so it's restarted; not while downloads are
  // running through it. Stremio Service started by Stremio also keeps holding Stremio's debug port
  // after Stremio closes, so the next Stremio gets none (no live Discord status): that's freed too.
  async function clearLeftoverServer(s) {
    if (s.restartServer === false || (await processRunning(SE))) return;
    if (!(await processRunning(["stremio-service", "stremio-runtime"]))) return;
    const debugHeld = await portOpen(9222);
    if (!debugHeld && pendingCount() > 0) { log("a streaming server is running downloads with Stremio closed: using it as it is"); return; }
    log(debugHeld ? "Stremio's debug port is held with Stremio closed: restarting the streaming server to free it" : "a streaming server was running with Stremio closed: restarting it");
    await stopServer();
    await waitFor(async () => !(await portOpen(11470)), 10_000, 500);
  }
  // A step before Stremio opens: before-launch.json next to this file names a command. The setup writes
  // one for a Stremio Enhanced that its own updater doesn't reach (update-stremio.ps1 copies in-app
  // updates over). Run with Stremio closed, before the F11 patch; waited for (2 min).
  async function beforeLaunch() {
    let cmd; try { cmd = JSON.parse(fs.readFileSync(path.join(here, "before-launch.json"), "utf8")).command; } catch { return; }
    if (!Array.isArray(cmd) || !cmd.length || (await processRunning(SE))) return;
    const r = await run(cmd[0], cmd.slice(1), 120_000);
    if (!r.ok) log("before-launch step failed: " + r.out.trim().slice(0, 200));
  }
  // Opens Stremio Enhanced with the extras that are switched on. False if it can't be found.
  async function openStremio(s) {
    await beforeLaunch();
    const exe = stremioExe();
    if (!exe) return false;
    closeToTrayOff();
    if (s.fullscreen !== false) await prepareFullscreen(exe);
    const args = [];
    // A streaming server already running (ours, or started another way) is used as is: Stremio
    // mustn't start Stremio Service on top of it.
    if ((s.ownServer !== false && (await startServer())) || (await portOpen(11470))) args.push("--no-stremio-server");
    // The first start after the setup needs the port too, to switch the plugins on (firstRunPlugins).
    if (s.debugPort !== false || getState().firstRun?.plugins?.length) args.push("--remote-debugging-port=9222", "--remote-allow-origins=*");
    startDetached(exe, args);
    return true;
  }
  // Right after the installer: switch its plugins on inside Stremio (Enhanced keeps that list in the
  // page's own storage, so no file can do it) and reload once. state.firstRun is written by the
  // installer's configure.mjs and removed when it worked, so a plugin you turn off later stays off.
  async function firstRunPlugins(port = 9222, tries = 60) {
    const want = getState().firstRun.plugins;
    const code = `(() => { if (!/(^|\\.)stremio\\.com$/.test(location.hostname) || !document.body) return "wait";
      let on = []; try { on = JSON.parse(localStorage.getItem("enabledPlugins") || "[]"); } catch {}
      const add = ${JSON.stringify(want)}.filter((p) => !on.includes(p)); if (!add.length) return "ok";
      localStorage.setItem("enabledPlugins", JSON.stringify([...on, ...add])); setTimeout(() => location.reload(), 300); return "ok"; })()`;
    for (let i = 0; i < tries; i++) {
      await sleep(2000);
      try {
        const page = (await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(3000) })).json()).find((t) => t.type === "page" && /^https:\/\/([\w-]+\.)*stremio\.com\//.test(t.url));
        if (!page) continue;
        const said = await new Promise((resolve, reject) => {
          const ws = new WebSocket(page.webSocketDebuggerUrl), t = setTimeout(() => { ws.close(); reject(new Error("no answer")); }, 5000);
          ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: code, returnByValue: true } }));
          ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id !== 1) return; clearTimeout(t); ws.close(); resolve(d.result?.result?.value); };
          ws.onerror = () => { clearTimeout(t); reject(new Error("couldn't connect")); };
        });
        if (said !== "ok") continue;
        delete getState().firstRun; save(); log("switched the plugins on in Stremio (first start)");
        return true;
      } catch {}
    }
    log("couldn't switch the plugins on by itself: turn them on in Stremio's Settings > Enhanced > Plugins");
    return false;
  }
  // Ends a session's VPN: off if this session turned it on (and the settings say so).
  async function endVpn(s, a, force = false) {
    if (session.owned && (force || s.autoDisconnect !== false)) {
      phase("disconnecting", a.name);
      const r = await disconnect({ closeApp: s.closeApp !== false });
      if (r.ok) remember(false);
      else if (s.warnIfStillOn !== false) message(here, "warn", "Strem+", `${a.name} didn't turn off after Stremio closed.\n\nIt's still connected: turn it off in its own app.`);
    } else remember(false);
    session.owned = false;
  }

  // joinable: a session is waiting for downloads with Stremio closed, so a button click opens Stremio
  // into it. opening: Stremio is being opened into it right now.
  // ending: "Pause downloads and turn off the VPN" ended this session; its loop stops at the next look.
  let joinable = false, opening = false, ending = false;
  // vpn: false = the plain Strem+ button: everything except the VPN steps.
  async function launch({ vpn } = {}) {
    startTrayApp();
    const noVpn = vpn === false;
    if (vpn === undefined) vpn = setup().useVpn !== false;
    if (await processRunning(SE)) { const exe = stremioExe(); if (exe) startDetached(exe); return; } // already open: just bring it up
    if (starting) return;
    // A session that's just ending: wait for it.
    if (running && !joinable) await waitFor(() => !running || joinable, 120_000, 500);
    const s = setup();
    let id = chosenId(), a = app(id);
    if (running) {
      // A session is running with Stremio closed (downloads from the TV, or ones finishing after
      // Stremio closed): open Stremio into it. It carries on as a normal session from here.
      if (opening) return;
      opening = true;
      if (getState().vpnSession?.bg) { delete getState().vpnSession.bg; save(); }
      try { phase("running", a.name); log("opening Stremio into the running session"); await openStremio(s); await waitFor(() => processRunning(SE), 30_000, 1000); }
      finally { opening = false; }
      return;
    }
    // Checked before the VPN is touched, and said out loud: on a new PC this once turned the VPN on,
    // opened nothing and left it on (2026-12-27).
    if (!stremioExe()) {
      phase("idle", "Stremio Enhanced not found");
      message(here, "warn", "Strem+", "Strem+ can't find Stremio Enhanced, so nothing was opened.\n\nRun the Strem+ setup again and choose the folder Stremio Enhanced is in.");
      return;
    }
    if (starting) return; // two clicks at once
    running = starting = true;
    try {
      const wasUp = await up(true);
      // A VPN an earlier button session turned on (and is still on): this session takes it over, so
      // it still gets turned off at the end.
      if (wasUp && getState().vpnSession?.owned) session.owned = true;
      if (vpn && id === "nordvpn" && s.nordLoginOff !== false) nordLoginTaskOff();
      // Turn the VPN on. If that can't be done, ask: try again, continue without it, or cancel.
      const uses = vpn && s.autoConnect !== false;
      const mustHave = !noVpn && getState().requireVpn !== false; // "Only download when the VPN is on"
      for (let tried = false; !wasUp;) {
        id = chosenId(); a = app(id);
        const own = async () => { session.owned = true; remember(true); await tunnelAnswering(20_000); };
        if (await up(true)) { if (tried) await own(); break; } // came on since the last look
        let kind;
        if (uses && isAuto(id)) {
          phase("connecting", a.name);
          tried = true;
          const r = await connect();
          if (r.ok) { await own(); break; }
          kind = "failed";
        } else if (uses && APPS[s.app]) kind = "missing";
        else if (mustHave) kind = "off";
        else break;
        if (s.askIfVpnFails === false) { phase("opening", "no VPN"); break; } // Stremio opens anyway; torrent downloads still wait for the VPN
        phase("asking", kind);
        const answer = await askWithoutVpn(here, kind, kind === "off" ? null : a, getState().requireVpn !== false, () => up(true));
        if (answer === "retry") continue;
        if (answer === "up") { if (tried) await own(); break; }
        if (answer === "cancel") {
          log("the VPN isn't on and Stremio wasn't opened (your answer)");
          if (tried) { phase("disconnecting", a.name); await disconnect({ closeApp: s.closeApp !== false }); }
          return;
        }
        phase("opening", "without the VPN (your answer)");
        break;
      }
      await clearLeftoverServer(s);
      phase("running", a.name);
      await openStremio(s);
      await waitFor(() => processRunning(SE), 30_000, 1000);
      starting = false;
      if (getState().firstRun?.plugins?.length) firstRunPlugins();
      await finish(s, a);
    } catch (e) { log("session failed: " + (e.stack || e.message)); }
    finally { running = starting = false; joinable = false; ending = false; phase("idle"); }
  }

  // Downloads from the TV or phone with Stremio closed. The helper calls this when requests from the
  // TV add-on are waiting: VPN on,
  // then only the streaming server (no Stremio window), and both off again once they're done.
  async function background() {
    const s = setup(), id = chosenId(), a = app(id);
    if (running || s.background === false) return false;
    if ((await processRunning(SE)) || (await portOpen(11470))) return false;
    const needVpn = getState().requireVpn !== false;
    if (needVpn && !mayControl() && !(await up(true))) { log("background: requests from the TV are waiting, but the VPN is off and Strem+ can't turn yours on; they wait until Stremio is opened"); return false; }
    running = true;
    try {
      log("background: downloads are waiting and Stremio is closed: downloading them in the background");
      if (id === "nordvpn" && s.nordLoginOff !== false) nordLoginTaskOff();
      const wasUp = await up(true);
      if (wasUp && getState().vpnSession?.owned) session.owned = true;
      if (!wasUp && mayControl() && (needVpn || s.autoConnect !== false)) {
        phase("connecting", a.name);
        const r = await connect();
        session.owned = r.ok && !r.already;
        if (session.owned) { remember(true); getState().vpnSession.bg = true; save(); }
        if (r.ok) await tunnelAnswering(20_000);
      }
      if (needVpn && !(await up(true))) { log("background: the VPN didn't connect; not starting the streaming server without it"); await endVpn(s, a, true); return false; }
      if (!(await startServer({ fallback: true, own: s.ownServer !== false }))) { log("background: couldn't start the streaming server"); await endVpn(s, a, true); return false; }
      phase("background", a.name);
      await finish(s, a, { background: true });
      return true;
    } catch (e) { log("background session failed: " + (e.stack || e.message)); return false; }
    finally { running = false; joinable = false; ending = false; phase("idle"); }
  }

  // With Stremio closed and downloads still going: is the VPN fine? If it dropped and this session
  // turned it on, stop the streaming server (so nothing downloads without it), reconnect, and start
  // the server again. False = the session should end.
  async function vpnStillOk(s, a) {
    if (switching) await switching; // "New VPN server" takes it down on purpose: wait for it
    if (ending) return false;
    if (getState().requireVpn === false || (await up(true))) return true;
    if (!session.owned || !isAuto(chosenId()) || s.reconnect === false) return false;
    log("the VPN dropped while downloads were running: stopping the streaming server and reconnecting");
    await stopServer();
    phase("connecting", a.name);
    const r = await connect();
    if (!r.ok) { log("the VPN didn't come back: ending the session"); return false; }
    await tunnelAnswering(20_000);
    await startServer({ fallback: true, own: s.ownServer !== false });
    return true;
  }
  // After Stremio is open (or, for a background session, the server): wait for Stremio to close,
  // then (optionally) for downloads to finish, counting requests from the TV the helper hasn't
  // collected yet. Reopening Stremio keeps the session going. Then stop the streaming server and
  // turn the VPN off.
  async function finish(s, a, { background = false } = {}) {
    let opened = !background;
    const seOpen = async () => opening || (await processRunning(SE));
    const left = () => `${pendingCount()} left`;
    const poll = () => (s.waitTv !== false ? pollRemote() : null);
    outer: for (;;) {
      joinable = false;
      while (await seOpen()) { opened = true; await sleep(3000); }
      joinable = true;
      if (!background && s.keepForDownloads === false) break;
      if (!(await vpnStillOk(s, a))) break;
      await poll();
      if (pendingCount() === 0) { await sleep(5000); await poll(); if (pendingCount() === 0 && !(await seOpen())) break; continue; }
      phase(opened ? "waiting-downloads" : "background", left());
      while (pendingCount() > 0 && !(await seOpen())) {
        await sleep(10_000);
        if (await seOpen()) break;
        if (!(await vpnStillOk(s, a))) break outer;
        phase(opened ? "waiting-downloads" : "background", left());
        if (pendingCount() === 0) await poll();
      }
      if (!(await seOpen())) { await sleep(5000); await poll(); if (pendingCount() === 0 && !(await seOpen())) break; }
      phase("running", a.name);
    }
    joinable = false;
    // Stremio Enhanced leaves Stremio Service running after it closes; its torrent engine would keep
    // sharing (without the VPN, once it's off). Stop it.
    if (!(await seOpen())) { await stopServer(); await sleep(1500); }
    // A background session nobody opened Stremio into always turns off the VPN it turned on (nobody
    // asked for it); otherwise "Turn the VPN off when I'm done" decides.
    await endVpn(s, a, !opened);
  }
  // Take over a session the helper was in when it stopped.
  setTimeout(async () => {
    const o = getState().vpnSession;
    if (!o?.owned || running) return;
    if (Date.now() - (o.at || 0) > 24 * 3600_000 || !(await up(true))) { remember(false); return; }
    log("session: taking over the one that was running when the helper stopped");
    running = true; session.owned = true;
    const s = setup(), a = app(chosenId());
    phase("running", a.name);
    try { await finish(s, a, { background: !!o.bg }); } catch (e) { log("session failed: " + (e.stack || e.message)); } finally { running = false; joinable = false; ending = false; phase("idle"); }
  }, 20_000);

  // ---- The tray's VPN buttons.
  // "New VPN server": a server can go stale mid-download (peers stop sending: "No data for 2 minutes").
  // Reconnects to a different one. With Stremio closed the streaming server is restarted around it,
  // so its torrents find peers again through the new server (like vpnStillOk); with Stremio open it's
  // left alone (Stremio uses it), and a video playing may stall for a few seconds. Who turns the VPN
  // off later doesn't change.
  // auto = the helper does it by itself because every download stands still (downloads.mjs, stuckTick,
  // which first makes sure nobody is watching). Then our own streaming server is restarted with Stremio
  // open too: a server whose torrents got stuck stays stuck on a new VPN server, and it mustn't keep
  // sharing during the few seconds without a VPN.
  let switching = null;
  const recent = []; // servers this helper switched to lately (not picked again)
  function newServer({ auto = false } = {}) {
    const id = chosenId(), a = app(id), s = setup();
    if (switching) return { ok: false, error: "Already finding a new server." };
    if (!mayControl()) return { ok: false, error: "Strem+ can't change this VPN's server: use its own app." };
    switching = (async () => {
      busy = "switching";
      try {
        if (!(await up(true))) return tell(false, `${a.name} isn't on, so there's no server to switch.`);
        const restart = (await portOpen(11470)) && (!(await processRunning(SE)) || (auto && s.ownServer !== false && canOwnServer()));
        let name = null;
        try { name = await a.pick?.(s.server || a.server?.fallback || "", recent); } catch (e) { log(`new server: couldn't get ${a.name}'s server list: ` + e.message); }
        log(`new server: ${name ? "switching to " + name : "reconnecting"}${restart ? " (streaming server restarted around it)" : ""}`);
        if (restart) await stopServer();
        if (a.reconnect) await a.reconnect(a.cli());
        else {
          await a.disconnect(a.cli(), up);
          await waitFor(async () => !(await up(true)), 20_000, 1000);
          await a.connect(a.cli(), s.server || a.server?.fallback || "", up, name);
        }
        let ok = await waitFor(() => up(true), 45_000, 1500);
        if (!ok) { log("new server: not up yet, connecting once more"); ok = (await connect()).ok; }
        if (ok) await tunnelAnswering(20_000);
        if (restart) await startServer({ fallback: true, own: s.ownServer !== false });
        if (name) { recent.push(name); if (recent.length > 10) recent.shift(); }
        if (ok) retryNow();
        if (ok && auto) log(`${a.name} is on a new server${name ? ` (${name})` : ""} because downloads were stuck`); // no pop-up when it just works
        else if (ok) tell(true, `${a.name} is on a new server${name ? ` (${name})` : ""}: downloads pick up again in a moment.`);
        else tell(false, `${a.name} didn't come back within a minute${session.owned && s.reconnect !== false ? "; Strem+ keeps trying" : ": turn it on in its own app"}. Downloads wait until it's on.`);
      } catch (e) { tell(false, "Couldn't switch servers: " + e.message); }
      finally { busy = null; switching = null; }
    })();
    return { ok: true, started: true };
  }

  // "Pause downloads and turn off the VPN": pause every download, end the session (its loop would
  // otherwise reconnect), stop the streaming server if Stremio is closed (its torrents would keep
  // sharing without the VPN) and turn the VPN off. With Stremio open its server stays (Stremio uses it).
  // vpnOffByPause remembers it, so resuming turns the VPN back on (resumed()).
  function pauseAndOff() {
    const id = chosenId(), a = app(id), s = setup();
    pause(true);
    if (!mayControl()) return { ok: true, vpn: false, error: "Downloads are paused. Strem+ can't turn this VPN off: use its own app." };
    getState().vpnOffByPause = true; save();
    if (running) { ending = true; session.owned = false; remember(false); }
    (async () => {
      if (switching) await switching;
      busy = "turning-off";
      try {
        if (!(await processRunning(SE))) await stopServer();
        if (!(await up(true))) return tell(true, `Downloads are paused and ${a.name} is off.`);
        const r = await disconnect({ closeApp: s.closeApp !== false });
        tell(r.ok, r.ok ? `Downloads are paused and ${a.name} is off. Resume downloads to turn it back on.` : `Downloads are paused, but ${a.name} didn't turn off: use its own app.`);
      } catch (e) { tell(false, "Couldn't turn the VPN off: " + e.message); }
      finally { busy = null; }
    })();
    return { ok: true, started: true };
  }

  // Downloads were resumed (the tray, the panel or the Downloads page). With Stremio closed they need
  // the streaming server and the VPN: a background session starts, unless one is still running
  // (a plain pause keeps it). With Stremio open, a VPN that "pause and turn off" turned off comes back.
  async function resumed() {
    if (busy === "turning-off") await waitFor(() => busy !== "turning-off", 60_000, 500); // resumed straight after: let it finish first
    const wasOff = !!getState().vpnOffByPause;
    if (wasOff) { delete getState().vpnOffByPause; save(); }
    const id = chosenId(), a = app(id);
    if (await processRunning(SE)) {
      if (!wasOff || getState().requireVpn === false || !mayControl() || (await up(true))) return;
      busy = "connecting";
      try {
        const r = await connect();
        if (r.ok && !r.already && running) { session.owned = true; remember(true); }
        tell(r.ok, r.ok ? `${a.name} is back on: downloads carry on.` : r.error + " Downloads wait until it's on.");
      } finally { busy = null; }
      return;
    }
    if (running && !ending) return;
    if (running) await waitFor(() => !running, 30_000, 500);
    if (pendingCount() > 0 && setup().background !== false) background().catch(() => {});
  }

  // Our shortcuts (desktop, Start menu, and one pinned to the taskbar) are .lnk files that run
  // launch-stremio.vbs. All are named "Strem+" since 2026-12-17; the icon says whether it handles the
  // VPN (purple star) or not (green star).
  const SHORTCUT_DIRS = `@([Environment]::GetFolderPath('Desktop'), (Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs'), (Join-Path $env:APPDATA 'Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar'))`;
  const iconFile = () => path.join(here, setup().useVpn !== false && isAuto(chosenId()) ? "strem-plus-vpn.ico" : "strem-plus.ico");
  const DESC = () => setup().useVpn !== false && isAuto(chosenId()) ? "Turns on your VPN, opens Stremio, and turns the VPN off when you are done (Strem+)" : "Opens Stremio with the Strem+ extras (Strem+)";
  function ps(script, env) {
    return new Promise((resolve, reject) => execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script],
      { windowsHide: true, timeout: 20_000, env: { ...process.env, ...env } },
      (err, out, errOut) => (err ? reject(new Error(String(errOut || err.message).trim().split("\n").pop())) : resolve(String(out || "").trim()))));
  }
  // Points every shortcut of ours at the right icon (after "use my VPN" or the VPN app changes).
  async function retintShortcuts() {
    try {
      const out = await ps(`$ws = New-Object -ComObject WScript.Shell; $n = 0
foreach ($dir in ${SHORTCUT_DIRS}) { Get-ChildItem $dir -Filter '*.lnk' -ErrorAction SilentlyContinue | ForEach-Object {
  $l = $ws.CreateShortcut($_.FullName)
  if ($l.Arguments -match 'launch-stremio\\.vbs' -and $l.Arguments -notmatch 'novpn' -and $l.IconLocation -ne ($env:SP_ICON + ',0')) { $l.IconLocation = $env:SP_ICON + ',0'; $l.Description = $env:SP_DESC; $l.Save(); $n++ } } }
if ($n) { ie4uinit.exe -show }; $n`, { SP_ICON: iconFile(), SP_DESC: DESC() });
      if (out && out !== "0") log(`shortcut icons updated (${out})`);
    } catch (e) { log("couldn't update the shortcut icons: " + e.message); }
  }

  // The desktop and Start menu shortcut "Strem+". It runs launch-stremio.vbs (next to this file), which
  // starts this helper if needed and asks it for a session (VPN or not: the useVpn setting).
  async function makeButton() {
    const vbs = path.join(here, "launch-stremio.vbs");
    if (!fs.existsSync(vbs)) throw new Error("launch-stremio.vbs is missing next to the helper");
    const live = await runningStremioPath();
    if (live && !/\\Programs\\stremio-enhanced\\/i.test(live) && !setup().stremioExe) { getState().vpnSetup = { ...setup(), stremioExe: live }; save(); }
    const out = await ps(`$ws = New-Object -ComObject WScript.Shell
$made = @()
$ours = { param($f) (Test-Path $f) -and ($ws.CreateShortcut($f).Arguments -match 'launch-stremio\\.vbs') }
foreach ($dir in @([Environment]::GetFolderPath('Desktop'), (Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs'))) {
  # Older names of ours ("Stremio + <VPN>", "Strem+VPN"): removed, so there's one "Strem+".
  Get-ChildItem $dir -Filter '*.lnk' -ErrorAction SilentlyContinue | Where-Object { $_.BaseName -match '^(Stremio \\+ |Strem\\+VPN)' -and (& $ours $_.FullName) } | Remove-Item -ErrorAction SilentlyContinue
  # Never overwrite a shortcut that isn't ours.
  $file = Join-Path $dir 'Strem+.lnk'
  if ((Test-Path $file) -and -not (& $ours $file)) { $file = Join-Path $dir 'Strem+ (shortcut).lnk' }
  $made += $file
  $l = $ws.CreateShortcut($file)
  $l.TargetPath = "$env:WINDIR\\System32\\wscript.exe"; $l.Arguments = '"' + $env:SP_VBS + '"'; $l.WorkingDirectory = $env:SP_DIR
  $l.Description = $env:SP_DESC; $l.IconLocation = $env:SP_ICON + ',0'
  $l.Save()
}
$made -join '|'`, { SP_VBS: vbs, SP_DIR: here, SP_DESC: DESC(), SP_ICON: iconFile() });
    const files = out.split("|").filter(Boolean);
    retintShortcuts(); // a pinned one too
    return { name: files[0] ? path.basename(files[0], ".lnk") : "Strem+", files };
  }

  async function state() {
    const s = setup(), id = chosenId();
    return {
      setup: s, chosen: id, installed: installed(), auto: isAuto(id), connected: await up(), session: busy ? { ...session, phase: busy } : session,
      stremioExe: stremioExe(), canOwnServer: canOwnServer(),
      apps: Object.fromEntries(Object.entries(APPS).map(([k, v]) => [k, { name: v.name, installed: !!v.cli(), canAuto: isAuto(k), server: v.server || null }])),
    };
  }

  async function handle(p, body, send) {
    if (p === "/vpn/settings") {
      const cur = setup(), next = { ...cur };
      if (typeof body.app === "string" && (body.app === "auto" || APPS[body.app])) next.app = body.app;
      delete next.appPath; // from the dropped "you connect it" apps
      for (const k of ["server", "stremioExe"]) if (typeof body[k] === "string") next[k] = body[k].trim().slice(0, 260);
      for (const k of Object.keys(DEFAULTS)) if (typeof DEFAULTS[k] === "boolean" && typeof body[k] === "boolean") next[k] = body[k];
      getState().vpnSetup = next; save();
      if (next.useVpn !== cur.useVpn || next.app !== cur.app) retintShortcuts();
      return send(200, await state());
    }
    if (p === "/vpn/connect") return send(200, await connect());
    if (p === "/vpn/disconnect") return send(200, await disconnect({ closeApp: !!body.closeApp }));
    if (p === "/vpn/launch") { launch({ vpn: body.vpn === false ? false : undefined }); return send(200, { ok: true }); } // "novpn" shortcuts (older plain ones) send vpn: false
    if (p === "/vpn/make-button") { try { return send(200, await makeButton()); } catch (e) { return send(500, { error: e.message }); } }
    if (p === "/vpn/new-server") return send(200, newServer());
    if (p === "/vpn/pause-off") return send(200, pauseAndOff());
    send(404, { error: "not found" });
  }

  return {
    state, handle, background, resumed, newServer, tell,
    firstRunPlugins,
    session: () => (busy ? { ...session, phase: busy } : session),
    // For /dl/state: can Strem+ switch this VPN on, off and to a new server; the last button's result.
    control: () => ({ app: app(chosenId()).name, auto: mayControl(), offByPause: !!getState().vpnOffByPause, notice }),
  };
}
