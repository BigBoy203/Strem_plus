// downloads.mjs: the downloads side of the Strem+ helper (DownloadAhead's engine).
//
// Downloads episodes and movies ahead of time into a folder you pick, serves them back to Stremio as
// "📁 Downloaded" streams, and deletes them once watched (unless kept). Torrents are downloaded through
// Stremio's own streaming server (http://127.0.0.1:11470/<infoHash>/<fileIdx>), so the same engine,
// trackers and network are used. That server runs while Stremio is open, after it closes while the
// Strem+ shortcut finishes downloads, and in the background for downloads sent from the TV (vpn.mjs).
// When it isn't running, downloads wait and resume (HTTP Range) once it's back.
// With "Only download when the VPN is on", torrent downloads wait for a VPN and stop the moment it
// drops (vpnUp() + a 10 s watchdog).
//
// ENDPOINTS. POSTs come from Stremio (its origin), or from a local program that sends the header
// "x-strem-plus" and no Origin (the Strem+ tray app, the shortcut). Browsers always send an Origin on
// these, so a web page can't pass as one.
//  State and settings
//   GET  /dl/state                  -> everything the Downloads page and the tray show
//   POST /dl/settings {...}         -> autoDelete, convertToMp4, disabledTypes, audioLang, parallel,
//                                      sizeLimitGB, requireVpn, paused, remote: {enabled, url}
//  Downloads
//   POST /dl/add      {item}        -> queue a download
//   POST /dl/remove   {key}         -> cancel or delete one
//   POST /dl/move     {key, to}     -> move one "up", "down", "top" or "bottom" in the queue
//   POST /dl/move-many {keys, to}   -> the same for several (they keep their order)
//   POST /dl/keep     {key, keep}   -> keep one (never deleted automatically)
//   POST /dl/format   {key, format} -> "original" keeps it as is; "mp4"/"mov"/"mkv" converts it
//   POST /dl/check                  -> find files missing from the list, re-check MP4/MOV audio
//  Watching
//   POST /dl/watched  {videoId}     -> watched: deleted once the player lets go (unless kept or
//                                      "delete after watching" is off)
//   POST /dl/left     {videoId}     -> the player for that episode closed
//   GET  /dl/file/<key>[.<ext>]     -> the file itself (Range supported). The extension changes when
//                                      a file is repackaged, so the streaming server doesn't reuse
//                                      its cached probe of the old one.
//   GET  /addon/manifest.json, /addon/stream/<type>/<id>.json -> the "📁 Downloaded" streams add-on
//  The download folder
//   GET  /dl/browse?path=           -> folders inside path (drives + Videos/Downloads/Desktop if empty)
//   POST /dl/set-folder {path}      -> set the folder (must exist and be writable)
//   POST /dl/mkdir {path, name}     -> create a folder (the in-app folder picker)
//   POST /dl/open-folder {key?}     -> open the folder in Explorer (or select one download's file)
//  The shortcut and the VPN: /vpn/* (vpn.mjs)
//  The version and updates: /update/* (update.mjs)
//  The TV add-on: see "TV add-on" below

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import http from "node:http";
import https from "node:https";
import crypto from "node:crypto";
import os from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { createVpn } from "./vpn.mjs";
import { createUpdate } from "./update.mjs";
import { fileURLToPath } from "node:url";

const ENGINE = "http://127.0.0.1:11470";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const STATE_FILE = path.join(HERE, "downloads.json");
const RETRY_MS = 20_000;          // wait before retrying when the engine is down or a download fails
const STALL_MS = 120_000;         // abort and retry a download that received nothing for this long
const STUCK_MS = 6 * 60_000;      // no torrent got anything for this long: the VPN server is probably stale (stuckTick)
const TV_DELETE_MS = 24 * 3600_000; // watched on the TV or phone: deleted this long after it was last played
const IDLE_DELETE_MS = 10 * 60_000; // watched but the player never said it left: delete after this idle

// autoDelete: delete episodes once watched (per-item `keep` overrides it).
// convertToMp4: repackage finished downloads as MP4 (per-item `format: "original"|"mp4"` overrides it).
// disabledTypes: file types (e.g. "mkv") turned off on the Downloads page: not offered as "📁 Downloaded"
// streams until turned back on or converted.
// audioLang: when converting keeps a single audio track, the language to keep (ISO 639-2 code, e.g.
// "eng"), or "first" for the release's first track. Falls back to the first track if none match.
// requireVpn: torrents only download while a VPN is connected (see vpnUp()).
// remote: { enabled, url }: take download requests from the TV add-on at url (see "TV add-on").
let state = { folder: "", autoDelete: true, convertToMp4: true, disabledTypes: [], audioLang: "eng", requireVpn: true, remote: { enabled: false, url: "" }, items: {} };
// downloads.json is copied to downloads.json.bak on every start. If it can't be read, the backup is
// used and the broken file is kept as downloads.json.broken-<time>. (2026-12-10: a power cut while
// saving left a broken file, the helper silently started over with an empty list, and the next
// save overwrote it, so every download vanished from the page while the files stayed on disk.)
const readState = (f) => {
  const s = JSON.parse(fs.readFileSync(f, "utf8").replace(/^﻿/, ""));
  if (!s || typeof s !== "object" || typeof s.items !== "object" || !s.items) throw new Error("not a download list");
  return s;
};
let stateFrom = "";
for (const f of [STATE_FILE, STATE_FILE + ".bak"]) {
  try { state = { ...state, ...readState(f) }; stateFrom = f; break; }
  catch (e) {
    if (e.code === "ENOENT") continue;
    try { fs.copyFileSync(f, `${f}.broken-${Date.now()}`); } catch {}
    console.log(`couldn't read ${path.basename(f)}: ${e.message}`);
  }
}
if (stateFrom === STATE_FILE) try { fs.copyFileSync(STATE_FILE, STATE_FILE + ".bak"); } catch {}
// A download that was running when the helper stopped resumes from its .part file.
for (const it of Object.values(state.items)) {
  if (it.status === "downloading") it.status = "queued";
  it.optimizing = false; it.repairing = false; it.checking = false; // work cut off by a restart starts over
  if (it.optimizedFile && !it.optimizedTo) it.optimizedTo = "mp4"; // made before other targets existed
}

// helper.log next to this file (the helper runs with no console, so console.log is lost).
const logLine = (msg) => { console.log(msg); try { fs.appendFileSync(path.join(HERE, "helper.log"), `${new Date().toISOString()}  downloads: ${msg}\n`); } catch {} };

const live = {};   // key -> { speed, req, lastData, reads, lastRead, left }
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    // Flushed to disk before the rename, so a power cut leaves the old file or the new one, never a broken one.
    let fh;
    try {
      fh = await fsp.open(STATE_FILE + ".tmp", "w");
      await fh.writeFile(JSON.stringify(state, null, 1)); await fh.sync(); await fh.close(); fh = null;
      await fsp.rename(STATE_FILE + ".tmp", STATE_FILE);
    } catch { try { await fh?.close(); } catch {} }
  }, 500);
}
// Queue position. Items carry `order` once they've been moved; before that, when they were added.
const rank = (it) => (typeof it.order === "number" ? it.order : it.addedAt);
const PENDING = ["queued", "downloading", "waiting", "error"];

const L = (key) => (live[key] ||= { speed: 0, reads: 0, lastRead: 0, left: false });

// ---------------------------------------------------------------- helpers
const safeName = (s) => String(s).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/\s+/g, " ").trim().slice(0, 180) || "video";
const MIME = { ".mkv": "video/x-matroska", ".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm", ".avi": "video/x-msvideo", ".ts": "video/mp2t", ".m2ts": "video/mp2t", ".mov": "video/quicktime", ".wmv": "video/x-ms-wmv", ".flv": "video/x-flv" };

function engineUp() {
  return new Promise((resolve) => {
    const r = http.get(ENGINE + "/settings", { timeout: 3000, agent: false }, (res) => { res.resume(); resolve(res.statusCode < 500); });
    r.on("error", () => resolve(false)); r.on("timeout", () => { r.destroy(); resolve(false); });
  });
}

function sourceUrl(it) {
  return it.infoHash ? `${ENGINE}/${it.infoHash}/${it.fileIdx}` : it.url;
}

// ---------------------------------------------------------------- pause
// "Pause downloads" in the Strem+ tray: running downloads stop (they resume from their .part
// files) and nothing new starts until "Resume".
const PAUSED_MSG = "Paused (resume from the Strem+ tray or the Downloads page)";
function setPaused(on) {
  state.paused = !!on;
  for (const it of Object.values(state.items)) {
    if (on && running.has(it.key)) { it.userPaused = true; live[it.key]?.req?.destroy(new Error("paused")); }
    if (!on && it.status === "waiting" && it.error === PAUSED_MSG) { it.status = "queued"; it.error = ""; it.retryAt = 0; }
  }
  if (on) for (const it of Object.values(state.items)) if (PENDING.includes(it.status) && !running.has(it.key)) { it.status = "waiting"; it.error = PAUSED_MSG; }
  save();
  if (!on) setImmediate(pump);
}

// ---------------------------------------------------------------- VPN check
// With requireVpn on (the default), torrents only download while a VPN tunnel is up, and a running
// torrent download stops the moment it drops (it resumes when the VPN is back). Direct links
// (debrid) aren't peer-to-peer and aren't held back. Windows: any adapter that's Up and looks like a
// VPN by its name or description. Networks that link PCs together or to an office (Radmin, Hamachi,
// Tailscale, Cisco...) don't count: with those on, your own internet address still shows.
// The answer is kept 8 s, so the PowerShell check runs at most that often, and only when it matters.
const VPN_ADAPTER = /VPN|NordLynx|WireGuard|Wintun|TAP-|Mullvad|Surfshark|Private Internet|CyberGhost|Windscribe|TunnelBear|TorGuard|hide\.me|Hotspot Shield|Cloudflare ?WARP/i;
const NOT_PRIVATE = /Radmin|Hamachi|Tailscale|ZeroTier|Cisco|AnyConnect|Forti|GlobalProtect|PANGP|Pulse Secure|Juniper|Check ?Point|SonicWall|Zscaler/i;
const isVpn = (name) => VPN_ADAPTER.test(name) && !NOT_PRIVATE.test(name);
let vpn = { at: 0, up: false, p: null };
const needVpn = (it) => state.requireVpn !== false && !!it.infoHash;
// fresh = check now instead of using the last answer (the shortcut's session, "Turn on now").
function vpnUp(fresh) {
  if (!fresh && Date.now() - vpn.at < 8000) return Promise.resolve(vpn.up);
  return (vpn.p ||= new Promise((resolve) => {
    const done = (up) => { vpn = { at: Date.now(), up, p: null }; resolve(up); };
    // Quick answer without PowerShell when a VPN adapter's name gives it away (NordLynx, WireGuard...).
    const names = Object.keys(os.networkInterfaces());
    if (names.some((n) => /^(utun|wg|tun|tap|proton)/i.test(n) || isVpn(n))) return done(true);
    if (process.platform !== "win32") return done(false);
    const p = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      "Get-NetAdapter -IncludeHidden -ErrorAction SilentlyContinue | Where-Object Status -eq 'Up' | ForEach-Object { $_.InterfaceDescription + ' | ' + $_.Name }"], { windowsHide: true });
    let out = "";
    const t = setTimeout(() => p.kill(), 15000);
    p.stdout.on("data", (d) => (out += d));
    p.on("error", () => { clearTimeout(t); done(false); });
    p.on("close", () => { clearTimeout(t); done(out.split(/\r?\n/).some(isVpn)); });
  }));
}
// Stop running torrent downloads if the VPN drops (checked every 10 s while one runs).
setInterval(async () => {
  const torrents = [...running].map((k) => state.items[k]).filter((it) => it && needVpn(it));
  if (!torrents.length || (await vpnUp())) return;
  for (const it of torrents) { it.vpnPaused = true; live[it.key]?.req?.destroy(new Error("The VPN disconnected")); }
  logLine(`VPN is down: paused ${torrents.length} download(s)`);
}, 10_000).unref();

// ---------------------------------------------------------------- keep the PC awake
// Windows puts the PC to sleep after it's been idle a while, even mid-download. While a download
// runs, a small hidden PowerShell holds "system required" (SetThreadExecutionState), the same thing
// video players do. It ends with the downloads, and on its own if this helper dies.
let awake = null;
function keepAwake(on) {
  if (process.platform !== "win32" || !!awake === on) return;
  if (!on) { try { awake.kill(); } catch {} awake = null; return; }
  const ps = `Add-Type -Name P -Namespace StremPlus -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);'
[StremPlus.P]::SetThreadExecutionState([uint32]2147483649) | Out-Null
while (Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue) { Start-Sleep 20 }`;
  awake = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { windowsHide: true, stdio: "ignore" });
  awake.on("exit", () => { awake = null; });
  awake.on("error", () => { awake = null; });
}

// Before streaming a torrent's file, tell the engine about it with its trackers. A plain
// GET /<infoHash>/<fileIdx> for a torrent it doesn't know creates it with DHT only, which can take
// minutes to find peers (and a later /create never adds the trackers).
const TRACKERS = ["udp://tracker.opentrackr.org:1337/announce", "udp://open.stealth.si:80/announce", "udp://tracker.torrent.eu.org:451/announce",
  "udp://exodus.desync.com:6969/announce", "udp://open.demonii.com:1337/announce"].map((t) => "tracker:" + t);
function prepTorrent(it) {
  return new Promise((resolve) => {
    const sources = [...new Set([...(it.sources || []), ...TRACKERS, "dht:" + it.infoHash])];
    const body = JSON.stringify({ torrent: { infoHash: it.infoHash }, peerSearch: { sources, min: 40, max: 150 } });
    const r = http.request(`${ENGINE}/${it.infoHash}/create`, { method: "POST", agent: false, timeout: 15000,
      headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) } }, (res) => { res.resume(); resolve(res.statusCode < 300); });
    r.on("error", () => resolve(false)); r.on("timeout", () => { r.destroy(); resolve(false); });
    r.end(body);
  });
}

async function removeFiles(it) {
  for (const f of [it.file, it.file + ".part", it.optimizedFile, it.oldFile].filter(Boolean)) {
    try { await fsp.unlink(f); } catch (e) { if (e.code !== "ENOENT") throw e; }
  }
}

// ---------------------------------------------------------------- downloader
// Runs up to `state.parallel` downloads at once (1-5, set on the Downloads page), in queue order.
const MAX_PARALLEL = 5;
const parallel = () => Math.min(MAX_PARALLEL, Math.max(1, Math.floor(Number(state.parallel) || 1)));
const running = new Set(); // keys of downloads in progress
// sizeLimitGB: the most all downloads may take together (0 = no limit). Counts finished files
// (until deleted) and running downloads at their full size.
const sizeLimit = () => Math.max(0, Number(state.sizeLimitGB) || 0) * 1024 ** 3;
const usedBytes = () => Object.values(state.items).reduce((a, it) =>
  a + (["done", "watched"].includes(it.status) || running.has(it.key) ? it.size || 0 : 0), 0);
let pumping = false;

function publicItem(it) {
  const l = live[it.key] || {};
  // fileType: MKV/MP4/...; playback: how Stremio will play it (see "optimize for direct play").
  // playback: how Stremio will play it / what the converter is doing (see "convert for direct play").
  const t = targetOf(it);
  const playback = it.checking ? "checking" : it.repairing ? "repairing" : it.optimizedFile && it.optimizedRepair ? "repaired"
    : it.optimizing ? "optimizing" : it.optimizedFile ? "swapping"
    : it.optimized === "failed" ? "failed" : it.optimized === "skipped" ? "converter"
    : FF && it.status === "done" && needsWork(it) ? "pending" : it.optimized === true ? "direct" : !t ? "kept" : "converter";
  const fileType = path.extname(it.file).slice(1).toUpperCase();
  return { ...it, speed: it.status === "downloading" ? Math.round(l.speed || 0) : 0,
    fileType, originalType: it.originalType || fileType, target: t, converting: it.optimizing || it.optimizedTo || null,
    deleteAt: tvDeleteAt(it), playback, optimizing: !!it.optimizing, optimizedFile: undefined, optimizedTo: undefined, oldFile: undefined };
}

// Starts queued downloads until `parallel()` are running. Only one pump runs at a time, so the
// await below can't let two of them start the same item.
async function pump() {
  if (pumping || state.paused) return;
  pumping = true;
  try {
    while (running.size < parallel() && !state.paused) {
      const next = Object.values(state.items)
        .filter((it) => PENDING.includes(it.status) && !running.has(it.key) && !(it.retryAt > Date.now()))
        .sort((a, b) => rank(a) - rank(b))[0];
      if (!next) return;
      // Total size limit: wait (keeping its place in the queue) until watched episodes are deleted.
      const limit = sizeLimit();
      if (limit && next.size && usedBytes() + next.size > limit) {
        const msg = next.size > limit ? `Bigger than your ${state.sizeLimitGB} GB download limit`
          : `Waiting for room: your ${state.sizeLimitGB} GB download limit is reached`;
        if (next.status !== "waiting" || next.error !== msg) { next.status = "waiting"; next.error = msg; save(); }
        return;
      }
      if (needVpn(next) && !(await vpnUp())) {
        next.status = "waiting"; next.error = "Waiting for the VPN to connect"; next.retryAt = Date.now() + 10_000; save();
        continue; // a direct link doesn't need it
      }
      if (next.infoHash && !(await engineUp())) {
        next.status = "waiting"; next.error = "Waiting for Stremio to be open"; next.retryAt = Date.now() + RETRY_MS; save();
        continue; // the next one may not need the engine
      }
      if (!state.items[next.key]) continue; // removed while we checked
      running.add(next.key);
      keepAwake(true);
      runOne(next);
    }
  } finally { pumping = false; }
}

async function runOne(it) {
  try { await download(it); }
  catch (e) {
    if (state.items[it.key]) {
      it.status = it.cancelled ? it.status : it.vpnPaused || it.userPaused ? "waiting" : "error";
      const why = String(e.message || e).slice(0, 160);
      const held = it.cancelled || it.userPaused || it.vpnPaused;
      it.error = it.userPaused ? PAUSED_MSG : it.vpnPaused ? "Waiting for the VPN to connect" : noPeers(it) && NO_DATA.test(why) ? NO_PEERS_MSG : why;
      it.retryAt = Date.now() + (it.vpnPaused ? 10_000 : noPeers(it) ? 5 * 60_000 : RETRY_MS); // a dead release mustn't keep a slot busy
      save();
      // Why it failed goes in the log: the first time, when the reason changes, and every 30th try.
      const l = L(it.key);
      if (!held) { l.fails = (l.fails || 0) + 1; if (why !== l.lastFail || l.fails % 30 === 0) logLine(`"${it.title}" stopped at ${it.size ? Math.floor(((it.done || 0) / it.size) * 100) : 0}%: ${why} (try ${l.fails}; retrying)`); l.lastFail = why; }
    }
  } finally { delete it.vpnPaused; delete it.userPaused; running.delete(it.key); if (!running.size) keepAwake(false); setImmediate(pump); }
}

// ---------------------------------------------------------------- stuck downloads
// A VPN server can go stale: it stays connected, but peers stop sending and every download stands
// still. When torrents are trying and together got under 1 MB in STUCK_MS, Strem+ moves to another
// VPN server by itself (vpn.mjs newServer), up to MAX_SWITCHES times, but never while someone is
// watching or a fullscreen game is open (userBusy). If that doesn't help, the releases themselves are
// probably dead: it says so once (a pop-up from the tray), keeps retrying them every 5 minutes so they
// don't hold up the others, and leaves the VPN alone for DEAD_MS.
// state.vpnSetup.autoSwitch: false turns the switching off (no switch for it on the page).
const MOVING_BYTES = 1024 ** 2, MAX_SWITCHES = 2, DEAD_MS = 6 * 3600_000;
const NO_DATA = /^No data|^Connection ended|^Source answered HTTP 5|ECONNRESET|socket hang up|aborted/i;
const NO_PEERS_MSG = "Nobody seems to be sharing this release right now. Try another one, or leave it: it keeps trying";
const noPeers = (it) => !!it.noPeersAt && Date.now() - it.noPeersAt < DEAD_MS;
let torrentBytes = 0; // everything torrents received since the helper started
const stuck = { since: Date.now(), bytes: 0, switches: 0, held: "", busy: false };

// Someone would notice the VPN dropping for a few seconds: says what they're doing, or "".
async function userBusy() {
  if (Date.now() - tvWatchingAt < 3 * 60_000) return "something is playing on the TV";
  if (Object.values(live).some((l) => l.reads > 0 || Date.now() - (l.lastRead || 0) < 60_000)) return "a download is being watched";
  if (await stremioRunning()) {
    // Stremio's debug port (the Discord status uses it too) tells which page is open.
    let pages = null; try { pages = await (await fetch("http://127.0.0.1:9222/json/list", { signal: AbortSignal.timeout(3000) })).json(); } catch {}
    if (!Array.isArray(pages) || !pages.some((p) => /stremio/i.test(p.url || ""))) return "Stremio is open and doesn't say whether something is playing";
    if (pages.some((p) => /#\/player/.test(p.url || ""))) return "something is playing in Stremio";
  }
  return (await fullscreenApp()) ? "a fullscreen game or app is open" : "";
}
// Is the window in use a fullscreen one (it covers its monitor exactly; a maximized one doesn't), or is
// a game in exclusive fullscreen? Windows' "something is fullscreen" (state 2) isn't enough: it also
// says so while Stremio is fullscreen on another monitor. Stremio itself, checked above, doesn't count.
async function fullscreenApp() {
  if (process.platform !== "win32") return false;
  const ps = `Add-Type -Namespace SP -Name F -MemberDefinition '[DllImport("shell32.dll")] public static extern int SHQueryUserNotificationState(out int s);
[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint p);
[StructLayout(LayoutKind.Sequential)] public struct R { public int l, t, r, b; }
[StructLayout(LayoutKind.Sequential)] public struct M { public int size; public R mon; public R work; public uint flags; }
[DllImport("user32.dll")] public static extern bool GetWindowRect(System.IntPtr h, out R r);
[DllImport("user32.dll")] public static extern System.IntPtr MonitorFromWindow(System.IntPtr h, uint f);
[DllImport("user32.dll")] public static extern bool GetMonitorInfo(System.IntPtr m, ref M i);'
$s = 0; [void][SP.F]::SHQueryUserNotificationState([ref]$s); $h = [SP.F]::GetForegroundWindow(); $p = [uint32]0; [void][SP.F]::GetWindowThreadProcessId($h, [ref]$p)
$r = New-Object SP.F+R; $m = New-Object SP.F+M; $m.size = 40
$full = [SP.F]::GetWindowRect($h, [ref]$r) -and [SP.F]::GetMonitorInfo([SP.F]::MonitorFromWindow($h, 2), [ref]$m) -and $r.l -eq $m.mon.l -and $r.t -eq $m.mon.t -and $r.r -eq $m.mon.r -and $r.b -eq $m.mon.b
"$s|$full|" + (Get-Process -Id $p -ErrorAction SilentlyContinue).ProcessName`;
  try {
    const [st, full, name] = (await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps])).trim().split("|");
    return st === "3" || (full === "True" && !/^(Stremio Enhanced|explorer|LockApp)?$/i.test(name || "")); // explorer = the desktop
  } catch { return true; } // can't tell: don't switch
}
async function stuckTick() {
  if (stuck.busy) return;
  const now = Date.now(), torrents = Object.values(state.items).filter((it) => it.infoHash && PENDING.includes(it.status) && !noPeers(it));
  const trying = torrents.filter((it) => running.has(it.key) || (it.status === "error" && NO_DATA.test(it.error)));
  const moving = torrentBytes - stuck.bytes >= MOVING_BYTES;
  if (moving || !torrents.length) stuck.switches = 0;
  // Nothing to judge yet, or a session is still connecting or switching: start counting again.
  if (moving || !trying.length || state.paused || /^(connecting|switching|turning-off|disconnecting|asking)$/.test(vpnSetup.session().phase)) {
    stuck.since = now; stuck.bytes = torrentBytes; stuck.held = ""; return;
  }
  if (now - stuck.since < STUCK_MS) return;
  stuck.busy = true;
  try {
    const n = trying.length, names = trying.slice(0, 3).map((it) => it.title).join(", ") + (n > 3 ? ` and ${n - 3} more` : "");
    const mins = Math.round((now - stuck.since) / 60_000);
    if (stuck.switches < MAX_SWITCHES && state.vpnSetup?.autoSwitch !== false && vpnSetup.control().auto && (await vpnUp(true))) {
      const doing = await userBusy();
      if (doing) { if (stuck.held !== doing) logLine(`${n} download(s) got nothing for ${mins} minutes (${names}); not switching the VPN server while ${doing}`); stuck.held = doing; return; }
      logLine(`${n} download(s) got nothing for ${mins} minutes (${names}): trying another VPN server`);
      const r = vpnSetup.newServer({ auto: true });
      if (r.ok) { stuck.switches++; stuck.since = Date.now(); stuck.bytes = torrentBytes; stuck.held = ""; return; }
      logLine("couldn't switch: " + r.error);
    }
    const fresh = trying.filter((it) => !it.noPeersTold);
    for (const it of trying) { it.noPeersAt = Date.now(); it.noPeersTold = true; if (it.status === "error") { it.error = NO_PEERS_MSG; it.retryAt = Date.now() + 5 * 60_000; } }
    save();
    const text = `${names}: nothing is coming in${stuck.switches ? `, even on ${stuck.switches === 1 ? "another VPN server" : stuck.switches + " other VPN servers"}` : ""}. Nobody may be sharing ${n === 1 ? "this release" : "these releases"}: try another one${needVpn(trying[0]) && !vpnSetup.control().auto ? ", or another server in your VPN app" : ""}.`;
    if (fresh.length) vpnSetup.tell(false, text); else logLine(text);
    stuck.since = Date.now(); stuck.switches = 0;
  } finally { stuck.busy = false; }
}
setInterval(() => stuckTick().catch((e) => logLine("stuck check failed: " + (e.stack || e))), 30_000).unref();

function download(it) {
  // The async body runs inside .catch so a failing await (mkdir, stat...) becomes a normal
  // download error instead of an unhandled rejection.
  return new Promise((resolve, reject) => { downloadBody(it, resolve, reject).catch(reject); });
}

async function downloadBody(it, resolved, rejected) {
  {
    let stall = null;
    const resolve = (v) => { clearInterval(stall); resolved(v); }, reject = (e) => { clearInterval(stall); L(it.key).speed = 0; rejected(e); };
    const part = it.file + ".part";
    await fsp.mkdir(path.dirname(it.file), { recursive: true });
    let have = 0;
    try { have = (await fsp.stat(part)).size; } catch {}
    if (it.size && have >= it.size) return finish();

    // Make sure there's room for what's left (plus 1 GB to spare).
    try {
      const sf = await fsp.statfs(path.dirname(it.file));
      const free = sf.bavail * sf.bsize;
      if (it.size && free < it.size - have + 1024 ** 3) return reject(new Error("Not enough free space in the download folder"));
    } catch {}

    it.status = "downloading"; it.error = ""; it.done = have; save();
    if (it.infoHash) await prepTorrent(it);
    if (it.cancelled) return reject(new Error("cancelled"));
    if (it.vpnPaused || (needVpn(it) && !(await vpnUp()))) { it.vpnPaused = true; return reject(new Error("The VPN disconnected")); }
    const l = L(it.key);
    // The clock starts now, not when the source answers: for a torrent with no peers the streaming
    // server never answers at all, and such a download used to hold its slot forever (2026-12-20: every
    // slot was taken that way and the queue stood still for 15 hours).
    let windowBytes = 0, windowStart = Date.now(), got = 0;
    l.speed = 0; l.lastData = Date.now();
    stall = setInterval(() => {
      if (Date.now() - l.lastData > STALL_MS) { l.lastData = Date.now(); l.req?.destroy(new Error("No data for 2 minutes")); }
      const dt = (Date.now() - windowStart) / 1000;
      if (dt >= 2) { l.speed = windowBytes / dt; windowBytes = 0; windowStart = Date.now(); save(); }
    }, 1000);
    // Follows redirects (debrid links usually redirect to a CDN).
    const get = (url, hops, cb) => {
      const lib = url.protocol === "https:" ? https : http;
      // agent:false = a fresh connection each time. Stremio Service gets restarted between sessions,
      // and a pooled keep-alive socket to the old process fails with ECONNRESET.
      const r = lib.get(url, { agent: false, headers: { "user-agent": "DownloadAhead/1.0", ...(have ? { Range: `bytes=${have}-` } : {}) } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 5) {
          res.resume();
          l.req = get(new URL(res.headers.location, url), hops + 1, cb);
          return;
        }
        cb(res);
      });
      r.on("error", (e) => reject(it.cancelled ? new Error("cancelled") : e));
      return r;
    };
    const req = get(new URL(sourceUrl(it)), 0, (res) => {
      if (res.statusCode >= 300) { res.resume(); return reject(new Error("Source answered HTTP " + res.statusCode)); }
      if (have && res.statusCode === 200) have = 0; // source ignored the Range; start over
      const total = res.statusCode === 206
        ? Number((res.headers["content-range"] || "").split("/")[1]) || it.size
        : Number(res.headers["content-length"]) || it.size;
      if (total) it.size = total;
      const out = fs.createWriteStream(part, { flags: have ? "a" : "w" });
      l.out = out;
      l.lastData = Date.now();
      res.on("data", (chunk) => {
        windowBytes += chunk.length; got += chunk.length; it.done = (it.done || 0) + chunk.length; l.lastData = Date.now();
        if (it.infoHash) torrentBytes += chunk.length;
        if (it.noPeersAt && got > MOVING_BYTES) { delete it.noPeersAt; delete it.noPeersTold; } // someone's sharing it after all
      });
      res.pipe(out);
      const fail = (e) => { out.destroy(); reject(e); };
      res.on("error", fail);
      out.on("error", fail);
      out.on("finish", async () => {
        clearInterval(stall); l.speed = 0;
        if (it.cancelled) return resolve();
        let size = 0; try { size = (await fsp.stat(part)).size; } catch {}
        if (it.size && size < it.size) return reject(new Error("Connection ended early; will resume"));
        finish().catch(reject);
      });
    });
    l.req = req;

    async function finish() {
      await fsp.rename(part, it.file);
      it.status = "done"; it.done = it.size; it.finishedAt = Date.now(); it.error = ""; delete it.noPeersAt; delete it.noPeersTold; save();
      const l = L(it.key); if (l.fails) logLine(`"${it.title}" finished after ${l.fails} failed tries`); l.fails = 0; l.lastFail = "";
      resolve();
    }
  }
}

// Deletes watched files once the player has let go of them.
async function sweep() {
  for (const it of Object.values(state.items)) {
    if (it.status !== "watched" || it.keep) continue;
    const l = L(it.key);
    const idle = Date.now() - Math.max(l.lastRead || 0, it.watchedAt || 0);
    if (l.reads > 0) continue;
    if (!l.left && idle < IDLE_DELETE_MS) continue;
    try { await removeFiles(it); delete state.items[it.key]; delete live[it.key]; save(); }
    catch { /* still locked; try again next sweep */ }
  }
  // Watched on the TV or phone (tvPlayed): only after TV_DELETE_MS without being played anywhere, and
  // only while the add-on is reachable and doesn't say they're back in the middle of it.
  for (const it of Object.values(state.items)) {
    const at = tvDeleteAt(it);
    if (!at || Date.now() < at || L(it.key).reads > 0 || it.optimizing || it.checking || it.optimizedFile) continue;
    const said = tvSaid.get(it.key);
    if (!said || Date.now() - said.at > 2 * 60_000 || said.midway) continue;
    try { await removeFiles(it); delete state.items[it.key]; delete live[it.key]; tvSaid.delete(it.key); save(); logLine(`deleted "${it.title}" (watched on the TV or phone)`); }
    catch { /* still locked; try again next sweep */ }
  }
}

// ---------------------------------------------------------------- watched on the TV or phone
// The TV add-on notes which parts of a file it sent and for how long (server.js, "What's been watched"),
// and lists files played to the end in GET /pc/queue's `played`. This decides whether that's really a
// viewing: the playing time must fit the part that was sent (half of it at least, so a quick
// skip or a copy doesn't count). Then it's "watched", like on the PC, except that the file is only
// deleted a day after it was last played, so a mistake can be undone with 📌 Keep.
const tvSaid = new Map(); // key -> { at, midway }: the add-on's latest word on it
const tvDeleteAt = (it) => (it.status === "done" && it.tvWatchedAt && !it.keep && state.autoDelete !== false ? (it.tvLastAt || it.tvWatchedAt) + TV_DELETE_MS : 0);
const relOf = (it) => (state.folder ? path.relative(state.folder, it.file).split(path.sep).join("/") : "");
async function durationOf(it) {
  if (it.duration || !FF) return it.duration || 0;
  try { it.duration = Math.round(Number(await run(FF.ffprobe, ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", it.file])) || 0); save(); } catch {}
  return it.duration || 0;
}
async function tvPlayed(p) {
  const it = Object.values(state.items).find((x) => x.status === "done" && relOf(x) === p.file && x.size === p.size);
  const lastAt = Number(p.lastAt) || 0;
  if (!it || !lastAt || lastAt <= (it.tvHandled || 0)) return;
  tvSaid.set(it.key, { at: Date.now(), midway: !!p.midway });
  if (it.tvWatchedAt) { // already counted: playing it again starts the wait over
    if (lastAt > (it.tvLastAt || 0)) { it.tvLastAt = lastAt; save(); }
    return;
  }
  if (p.midway) return;
  const secs = await durationOf(it), need = secs ? 0.5 * p.covered * secs * 1000 : 10 * 60_000;
  if (!(p.activeMs >= need)) return;
  const before = it.watched;
  it.watched = true; it.watchedAt = lastAt;
  if (it.keep || state.autoDelete === false) it.tvHandled = lastAt; // just remember it was watched
  else { it.tvWatchedAt = Date.now(); it.tvLastAt = lastAt; }
  save();
  if (!before || it.tvWatchedAt) logLine(`"${it.title}" was watched on the TV or phone${it.tvWatchedAt ? "; it's deleted a day after it was last played" : ""}`);
}
// Kept, or "delete after watching" turned off: forget the planned delete (watching it again counts anew).
function tvForget(it) { if (!it.tvWatchedAt) return; it.tvHandled = it.tvLastAt || Date.now(); delete it.tvWatchedAt; delete it.tvLastAt; }
// ---------------------------------------------------------------- optimize for direct play
// Stremio only plays a file directly when it has no subtitle tracks inside it, one audio track,
// stereo (or mono) audio and a codec the browser can decode. Anything else goes through the
// streaming server's converter, which re-cuts the video into pieces; at every joint between two
// pieces the picture freezes for a few seconds. So each finished download is repackaged once into
// an MP4 that meets those rules: video copied as is (no quality loss), the first audio track
// mixed to stereo AAC with the dialogue kept forward, built-in subtitles dropped.
// Uses an FFmpeg next to this helper or in the folder above it, or one on PATH.
const FF = (() => {
  const exe = process.platform === "win32" ? ".exe" : "";
  const dirs = [path.join(HERE, "ffmpeg"), path.join(HERE, "..", "ffmpeg"), ""];
  for (const d of dirs) {
    const ffmpeg = d ? path.join(d, "ffmpeg" + exe) : "ffmpeg", ffprobe = d ? path.join(d, "ffprobe" + exe) : "ffprobe";
    if (d && !fs.existsSync(ffmpeg)) continue;
    try { if (spawnSync(ffmpeg, ["-version"], { timeout: 10000, windowsHide: true }).status === 0 && spawnSync(ffprobe, ["-version"], { timeout: 10000, windowsHide: true }).status === 0) return { ffmpeg, ffprobe }; } catch {}
  }
  return null;
})();
const PLAYABLE_VIDEO = ["h264", "hevc", "vp9"];   // what Stremio's player accepts directly
// What each conversion target makes. "smooth" targets meet Stremio's direct-play rules (one stereo
// AAC track, no subtitles). The others are built from `args`: MKV/TS/M2TS copy the tracks as they
// are; WEBM, AVI, WMV and FLV can't hold modern video, so the picture is re-encoded (slower, and
// for AVI/WMV/FLV a real downgrade). `needs` = encoders the FFmpeg build must have.
const STEREO = ["-ac", "2"];
const TARGETS = {
  mp4: { mux: "mp4", smooth: true },
  m4v: { mux: "mp4", smooth: true },
  mov: { mux: "mov", smooth: true },
  mkv: { mux: "matroska", args: ["-map", "0", "-c", "copy"] },
  webm: { mux: "webm", needs: ["libvpx-vp9", "libopus"], args: ["-map", "0:V:0", "-map", "0:a:0?", "-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8", "-row-mt", "1", "-crf", "32", "-b:v", "0", "-c:a", "libopus", "-b:a", "160k", ...STEREO, "-sn"] },
  ts: { mux: "mpegts", args: ["-map", "0:V:0", "-map", "0:a?", "-c", "copy", "-sn"] },
  m2ts: { mux: "mpegts", args: ["-map", "0:V:0", "-map", "0:a?", "-c", "copy", "-sn", "-mpegts_m2ts_mode", "1"] },
  avi: { mux: "avi", needs: ["mpeg4", "libmp3lame"], args: ["-map", "0:V:0", "-map", "0:a:0?", "-c:v", "mpeg4", "-vtag", "xvid", "-q:v", "4", "-c:a", "libmp3lame", "-b:a", "192k", ...STEREO, "-sn"] },
  wmv: { mux: "asf", needs: ["wmv2", "wmav2"], args: ["-map", "0:V:0", "-map", "0:a:0?", "-c:v", "wmv2", "-q:v", "4", "-c:a", "wmav2", "-b:a", "192k", ...STEREO, "-sn"] },
  flv: { mux: "flv", needs: ["flv", "libmp3lame"], args: ["-map", "0:V:0", "-map", "0:a:0?", "-c:v", "flv", "-q:v", "4", "-c:a", "libmp3lame", "-b:a", "192k", ...STEREO, "-ar", "44100", "-sn"] },
};
// Drop targets this FFmpeg can't make (missing encoders).
if (FF) {
  const enc = String(spawnSync(FF.ffmpeg, ["-hide_banner", "-encoders"], { timeout: 10000, windowsHide: true }).stdout || "");
  const have = new Set(enc.split(/\s+/));
  for (const [t, d] of Object.entries(TARGETS)) if ((d.needs || []).some((e) => !have.has(e))) delete TARGETS[t];
}
let optimizing = null, optChild = null;
const extOf = (f) => path.extname(f).slice(1).toLowerCase();
// Which file type this download should end up as, or null to leave it alone. The item's own choice
// (Keep original / Convert to...) wins, then the Downloads page's "Convert to MP4" switch.
const targetOf = (it) => (it.format === "original" ? null : TARGETS[it.format] ? it.format : state.convertToMp4 !== false ? "mp4" : null);
// Still needs converting? For a smooth target, `optimized === true` means the file is already that
// type and plays directly.
function needsWork(it) {
  const t = targetOf(it);
  if (!t) return false;
  return TARGETS[t].smooth ? !(extOf(it.file) === t && it.optimized === true) : extOf(it.file) !== t;
}

function run(bin, args, onSpawn) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { windowsHide: true });
    onSpawn?.(p);
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err = (err + d).slice(-2000)));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(err.trim().split("\n").pop() || "exit " + code))));
  });
}

// Names a language goes by in release tags: ISO 639-2 (both forms), ISO 639-1, and the English name.
const LANG_NAMES = {
  eng: ["eng", "en", "english"], spa: ["spa", "es", "spanish", "español", "espanol", "castellano", "latino"],
  fre: ["fre", "fra", "fr", "french", "français", "francais"], ger: ["ger", "deu", "de", "german", "deutsch"],
  ita: ["ita", "it", "italian", "italiano"], por: ["por", "pt", "portuguese", "português", "portugues"],
  rus: ["rus", "ru", "russian"], jpn: ["jpn", "ja", "japanese"], kor: ["kor", "ko", "korean"],
  chi: ["chi", "zho", "zh", "chinese", "mandarin", "cantonese"], hin: ["hin", "hi", "hindi"],
  ara: ["ara", "ar", "arabic"], dut: ["dut", "nld", "nl", "dutch"], pol: ["pol", "pl", "polish"],
  tur: ["tur", "tr", "turkish"], swe: ["swe", "sv", "swedish"], ukr: ["ukr", "uk", "ukrainian"],
};
// The audio track a single-track conversion keeps: the first one in the preferred language that
// isn't commentary or audio description; else any in that language; else the release's first track.
function pickAudio(audio) {
  if (!audio.length) return undefined;
  const names = LANG_NAMES[state.audioLang] || (state.audioLang && state.audioLang !== "first" ? [state.audioLang] : null);
  if (!names) return audio[0];
  const tagged = (s) => {
    const lang = String(s.tags?.language || "").toLowerCase();
    const title = String(s.tags?.title || "").toLowerCase();
    return names.includes(lang) || names.some((n) => n.length > 3 && new RegExp(`\\b${n}\\b`, "u").test(title));
  };
  const extra = (s) => /comment|descri|\bad\b|director/i.test(s.tags?.title || "") || s.disposition?.comment || s.disposition?.visual_impaired;
  return audio.find((s) => tagged(s) && !extra(s)) || audio.find(tagged) || audio[0];
}

// Does this file already play directly in Stremio? (Same rules as Stremio's own check.)
// `audio` is the track a conversion keeps (see pickAudio); `audio.n` is its position among the audio tracks.
async function inspect(file) {
  const j = JSON.parse(await run(FF.ffprobe, ["-v", "error", "-show_entries", "stream=codec_type,codec_name,channels:stream_tags=language,title:stream_disposition=attached_pic,comment,visual_impaired:format=format_name", "-of", "json", file]));
  const streams = j.streams || [];
  const video = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  const audio = streams.filter((s) => s.codec_type === "audio").map((s, n) => ({ ...s, n }));
  const direct = /mp4/.test(j.format?.format_name || "") && !streams.some((s) => s.codec_type === "subtitle") &&
    audio.length === 1 && audio[0].codec_name === "aac" && (audio[0].channels || 2) <= 2 && PLAYABLE_VIDEO.includes(video?.codec_name);
  return { video, audio: pickAudio(audio), direct };
}

// Stremio's player (Chromium) stops dead on a single damaged audio frame ("Error occurred when
// decoding"), where most players just skip it. FFmpeg's built-in AAC encoder very occasionally writes
// one, so every file we make is decoded once and its audio re-encoded if anything is wrong.
// Resolves with the number of errors (0 = clean, -1 = couldn't run FFmpeg).
function audioErrors(file) {
  return new Promise((resolve) => {
    const p = spawn(FF.ffmpeg, ["-hide_banner", "-nostdin", "-v", "error", "-i", file, "-map", "0:a?", "-f", "null", "-"], { windowsHide: true });
    optChild = p;
    let n = 0;
    p.stderr.on("data", (d) => { n += (String(d).match(/error|invalid/gi) || []).length; });
    p.on("error", () => resolve(-1));
    p.on("close", (code) => resolve(code === 0 ? n : Math.max(n, 1)));
  });
}
// Re-encode just the audio (the picture is copied as is), then check the result. Up to two tries.
async function repairAudio(src, dst, mux) {
  for (let i = 0; i < 2; i++) {
    await run(FF.ffmpeg, ["-hide_banner", "-nostdin", "-y", "-v", "error", "-i", src, "-map", "0", "-c", "copy",
      "-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart", "-f", mux, dst], (p) => (optChild = p));
    if ((await audioErrors(dst)) === 0) return true;
  }
  return false;
}

// Files already on disk: check each playable file's audio once, and repair it the same way. The
// repaired copy is swapped in by swapOptimized(), so never while the player is reading the file.
async function checkAudio(it) {
  const ext = extOf(it.file);
  it.checking = true; save();
  const n = await audioErrors(it.file);
  it.checking = false;
  if (n < 0) { save(); return; }                            // FFmpeg couldn't run: try again later
  it.audioChecked = true; save();
  if (n === 0) return;
  if (state.check) state.check.found++;
  const tmp = `${it.file}.${process.pid}0.optimizing`;
  it.optimizing = ext; it.repairing = true; save();
  try {
    if (await repairAudio(it.file, tmp, ext === "mov" ? "mov" : "mp4")) {
      it.optimizedFile = tmp; it.optimizedTo = ext; it.optimizedRepair = true;
      if (state.check) state.check.fixed++;
    }
    else { try { await fsp.unlink(tmp); } catch {} it.optimizeError = "Damaged audio that couldn't be repaired"; }
  } catch (e) {
    try { await fsp.unlink(tmp); } catch {}
    it.optimizeError = String(e.message || e).slice(0, 160);
  } finally { optChild = null; it.optimizing = false; it.repairing = false; it.checking = false; save(); }
}
// Files whose audio the check covers (MKV and others go through Stremio's converter, which skips damage).
const checkable = (it) => it.status === "done" && /^(mp4|m4v|mov)$/.test(extOf(it.file));

async function optimize(it) {
  const t = targetOf(it);
  const info = await inspect(it.file);
  if (TARGETS[t].smooth && info.direct && extOf(it.file) === t) { it.optimized = true; save(); return; }
  if (TARGETS[t].smooth && (!info.video || !PLAYABLE_VIDEO.includes(info.video.codec_name))) { it.optimized = "skipped"; save(); return; } // would still need converting
  const out = it.file.replace(/\.[^./\\]+$/, "") + "." + t;
  let tmp = `${out}.${process.pid}.optimizing`; // per-run name: a leftover from a crashed run can't clash
  let args;
  if (TARGETS[t].smooth) {
    const a = info.audio ? `0:a:${info.audio.n}` : null;
    const audio = !info.audio ? ["-an"]
      : info.audio.codec_name === "aac" && (info.audio.channels || 2) <= 2 ? ["-map", a, "-c:a", "copy"]
      // Centre channel (dialogue) at full level instead of the usual -3 dB, surrounds softer.
      : ["-map", a, "-c:a", "aac", "-b:a", "256k", "-af", "aresample=ochl=stereo:clev=1:slev=0.6:lfe_mix_level=0.5,alimiter=limit=0.97:level=false"];
    args = ["-map", "0:V:0", "-c:v", "copy", ...(info.video.codec_name === "hevc" ? ["-tag:v", "hvc1"] : []), ...audio,
      "-sn", "-dn", "-map_chapters", "-1", "-movflags", "+faststart"];
  } else {
    // Single-track targets keep the preferred-language track too.
    args = TARGETS[t].args.map((x) => (x === "0:a:0?" && info.audio ? `0:a:${info.audio.n}?` : x));
  }
  it.optimizing = t; it.optimizeError = ""; save();
  try {
    await run(FF.ffmpeg, ["-hide_banner", "-nostdin", "-y", "-v", "error", "-i", it.file, ...args, "-f", TARGETS[t].mux, tmp], (p) => (optChild = p));
    if (TARGETS[t].smooth && !(await inspect(tmp)).direct) throw new Error("converted file still isn't directly playable");
    if (TARGETS[t].smooth && (await audioErrors(tmp)) !== 0) {
      const fixed = `${out}.${process.pid}0.optimizing`;
      const ok = await repairAudio(tmp, fixed, TARGETS[t].mux);
      try { await fsp.unlink(tmp); } catch {}
      tmp = fixed;
      if (!ok) throw new Error("the converted audio has errors");
    }
    if (TARGETS[t].smooth) it.audioChecked = true;
    it.optimizedFile = tmp; it.optimizedTo = t; // swapped in by swapOptimized() once nothing is reading the original
  } catch (e) {
    try { await fsp.unlink(tmp); } catch {}
    // Stopped because they changed their mind mid-way: not a failure.
    if (targetOf(it) === t) { it.optimized = "failed"; it.optimizeError = String(e.message || e).slice(0, 160); }
  } finally {
    optChild = null; it.optimizing = false; save();
    if (!state.items[it.key]) try { await fsp.unlink(tmp); } catch {} // removed while it was being converted
  }
}

// Swap the converted file in, but never while the player is reading the original: the player
// asks for byte ranges, and the new file's bytes are in different places.
async function swapOptimized(it) {
  const l = L(it.key);
  if (l.reads > 0 || Date.now() - (l.lastRead || 0) < 60_000) return;
  const out = it.optimizedFile.replace(/(\.\d+)?\.optimizing$/, "");
  const old = it.file;
  try {
    await fsp.rename(it.optimizedFile, out);
    it.originalType ||= extOf(old).toUpperCase(); // what it was downloaded as, kept through later conversions
    it.file = out; it.filename = path.basename(out); it.size = (await fsp.stat(out)).size; it.done = it.size;
    it.optimized = TARGETS[it.optimizedTo]?.smooth ? true : false; it.checked = true;
    delete it.optimizedFile; delete it.optimizedTo; delete it.optimizedRepair; save();
  } catch { return; }
  if (old !== out) try { await fsp.unlink(old); } catch { it.oldFile = old; save(); } // still locked: retried below
}

// On start: drop half-written files from a run that was cut off (still-locked ones are retried next start).
setTimeout(async () => {
  const keepFiles = new Set(Object.values(state.items).map((it) => it.optimizedFile).filter(Boolean));
  for (const it of Object.values(state.items)) if (it.optimizedFile && !fs.existsSync(it.optimizedFile)) { delete it.optimizedFile; delete it.optimizedTo; save(); }
  for (const dir of new Set(Object.values(state.items).map((it) => path.dirname(it.file)))) {
    let names = []; try { names = await fsp.readdir(dir); } catch {}
    for (const n of names) if (n.endsWith(".optimizing") && !keepFiles.has(path.join(dir, n))) try { await fsp.unlink(path.join(dir, n)); } catch {}
  }
}, 500);

async function optimizeTick() {
  if (!FF) return;
  // Quick check (a fraction of a second each) so files that already play directly show as such
  // right away instead of waiting their turn behind conversions.
  for (const it of Object.values(state.items)) {
    if (it.status !== "done" || it.optimized || it.checked || it.optimizedFile || !fs.existsSync(it.file)) continue;
    try { if ((await inspect(it.file)).direct) it.optimized = true; } catch {}
    it.checked = true; save();
  }
  for (const it of Object.values(state.items)) {
    if (it.oldFile) try { await fsp.unlink(it.oldFile); delete it.oldFile; save(); } catch (e) { if (e.code === "ENOENT") { delete it.oldFile; save(); } }
    // Converted, but they've since picked something else: throw that file away.
    if (it.optimizedFile && !it.optimizedRepair && targetOf(it) !== it.optimizedTo) { try { await fsp.unlink(it.optimizedFile); } catch {} delete it.optimizedFile; delete it.optimizedTo; save(); }
    if (it.optimizedFile && it.status === "done") await swapOptimized(it);
  }
  if (optimizing) return;
  const next = Object.values(state.items).find((it) => it.status === "done" && !it.optimizedFile && needsWork(it) &&
    it.optimized !== "failed" && it.optimized !== "skipped" && fs.existsSync(it.file));
  if (!next) {
    const check = Object.values(state.items).find((it) => checkable(it) && !it.audioChecked && !it.optimizedFile && fs.existsSync(it.file));
    if (!check) return;
    optimizing = check.key;
    try { await checkAudio(check); } finally { optimizing = null; }
    return;
  }
  optimizing = next.key;
  try { await optimize(next); } catch (e) { next.optimizing = false; next.optimized = "failed"; next.optimizeError = String(e.message || e).slice(0, 160); save(); }
  finally { optimizing = null; }
}

setInterval(() => { pump(); sweep(); optimizeTick(); }, 5000).unref();
setTimeout(pump, 1000);

// ---------------------------------------------------------------- finding downloads already in the folder
// Adds video files in the download folder that aren't on the list (after the list was lost, or a
// folder that already holds downloads was picked). Runs on "Check files", after picking a folder,
// and at start-up when the list is empty. Each file needs a Stremio id to play from the episode
// page, so it's looked up on Cinemeta: DownloadAhead saves into <folder>\<show name>\<file>, so
// the folder name is the show (":" was saved as "_") and SxxEyy in the file name is the episode.
// No SxxEyy = a movie, matched by name and the year in the file name.
const CINEMETA = "https://v3-cinemeta.strem.io";
function getJson(url) {
  return new Promise((resolve) => {
    const r = https.get(url, { timeout: 15000, headers: { "user-agent": "strem-plus-helper" } }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return resolve(null); }
      let d = ""; res.setEncoding("utf8"); res.on("data", (c) => (d += c));
      res.on("end", () => { try { resolve(JSON.parse(d)); } catch { resolve(null); } });
    });
    r.on("error", () => resolve(null)); r.on("timeout", () => { r.destroy(); resolve(null); });
  });
}
const norm = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
async function findMeta(type, name, year) {
  const r = await getJson(`${CINEMETA}/catalog/${type}/top/search=${encodeURIComponent(name)}.json`);
  const metas = (r?.metas || []).filter((m) => /^tt\d+$/.test(m.id || ""));
  const n = norm(name);
  const yearOk = (m) => !year || String(m.releaseInfo || m.year || "").startsWith(String(year));
  return metas.find((m) => norm(m.name) === n && yearOk(m)) || metas.find((m) => norm(m.name) === n)
    || (year ? metas.find(yearOk) : null) || metas[0] || null;
}
const EPISODE = /\bS(\d{1,2})[ ._-]?E(\d{1,3})\b/i;
const qualityOf = (f) => (f.match(/\b(2160p|1080p|720p|576p|480p)\b/i)?.[1] || (/\b4k\b|\buhd\b/i.test(f) ? "2160p" : "")).toLowerCase();
let detecting = null;
function detect() {
  return (detecting ||= detectFiles().finally(() => { detecting = null; }));
}
async function detectFiles() {
  const result = { added: 0, unmatched: [] };
  if (!state.folder || !fs.existsSync(state.folder)) return result;
  const known = new Set(Object.values(state.items).flatMap((it) => [it.file, it.optimizedFile, it.oldFile]).filter(Boolean).map((f) => path.resolve(f).toLowerCase()));
  // <folder>\<show>\<file>, plus files straight in the folder.
  const groups = new Map(); // folder name -> [file paths]
  const add = (group, f) => { (groups.get(group) || groups.set(group, []).get(group)).push(f); };
  for (const ent of await fsp.readdir(state.folder, { withFileTypes: true })) {
    const full = path.join(state.folder, ent.name);
    if (ent.isDirectory()) {
      let inner = [];
      try { inner = await fsp.readdir(full, { withFileTypes: true }); } catch {}
      for (const f of inner) if (f.isFile()) add(ent.name, path.join(full, f.name));
    } else if (ent.isFile()) add("", full);
  }
  for (const [group, files] of groups) {
    const fresh = [];
    for (const f of files) {
      const ext = path.extname(f).toLowerCase();
      if (!MIME[ext] || known.has(path.resolve(f).toLowerCase())) continue;       // not a video (.part, .optimizing...) or already listed
      let st; try { st = await fsp.stat(f); } catch { continue; }
      if (/\bsample\b/i.test(path.basename(f)) && st.size < 500 * 1024 ** 2) continue;
      fresh.push({ f, st, ep: path.basename(f).match(EPISODE) });
    }
    if (!fresh.length) continue;
    const showName = group.replace(/_ /g, ": ").replace(/_/g, " ");
    const series = fresh.filter((x) => x.ep), movies = fresh.filter((x) => !x.ep);
    if (series.length) {
      const hit = await findMeta("series", showName || path.basename(series[0].f).split(EPISODE)[0].replace(/[._]+/g, " "));
      const meta = hit && (await getJson(`${CINEMETA}/meta/series/${hit.id}.json`))?.meta;
      for (const x of series) {
        if (!meta) { result.unmatched.push(path.basename(x.f)); continue; }
        const s = Number(x.ep[1]), e = Number(x.ep[2]);
        const v = (meta.videos || []).find((v) => v.season === s && (v.episode ?? v.number) === e);
        const epName = v?.name || v?.title || "";
        addFound(x, { videoId: v?.id || `${meta.id}:${s}:${e}`, metaId: meta.id, type: "series", title: `${meta.name} S${s}E${e}${epName ? " · " + epName : ""}` });
        result.added++;
      }
    }
    for (const x of movies) {
      const base = path.basename(x.f, path.extname(x.f));
      const year = (base.match(/\b(19[2-9]\d|20[0-4]\d)\b/) || group.match(/\b(19[2-9]\d|20[0-4]\d)\b/) || [])[1];
      const fromFile = base.split(/\b(?:19[2-9]\d|20[0-4]\d|2160p|1080p|720p)\b/)[0].replace(/[._()[\]]+/g, " ").trim();
      const hit = await findMeta("movie", showName || fromFile, year) || (showName && fromFile ? await findMeta("movie", fromFile, year) : null);
      if (!hit) { result.unmatched.push(path.basename(x.f)); continue; }
      addFound(x, { videoId: hit.id, metaId: hit.id, type: "movie", title: hit.name });
      result.added++;
    }
  }
  if (result.added) save();
  console.log(`detect: added ${result.added}, couldn't match ${result.unmatched.length}`);
  return result;
}
function addFound({ f, st }, ids) {
  const key = crypto.createHash("sha1").update("found|" + path.resolve(f).toLowerCase()).digest("hex").slice(0, 16);
  const ext = extOf(f);
  state.items[key] = {
    key, ...ids, release: path.basename(f, path.extname(f)).slice(0, 300), quality: qualityOf(path.basename(f)),
    filename: path.basename(f), file: f, size: st.size, done: st.size, status: "done", error: "", addedAt: st.mtimeMs, found: true,
    // A found MKV may have been kept as MKV on purpose (Keep original), so it isn't converted on its
    // own; Convert ▾ is there for it. MP4/MOV follow the page's switches and get the audio check.
    ...(/^(mp4|m4v|mov)$/.test(ext) ? {} : { format: "original" }),
  };
}
// Picked a folder (or started) with an empty list: look for downloads that are already there.
setTimeout(() => { if (state.folder && !Object.keys(state.items).length) detect().catch(() => {}); }, 3000);

// ---------------------------------------------------------------- HTTP
const readBody = (req) => new Promise((resolve, reject) => {
  let s = ""; req.on("data", (d) => { s += d; if (s.length > 100_000) req.destroy(); });
  req.on("end", () => { try { resolve(s ? JSON.parse(s) : {}); } catch (e) { reject(e); } });
  req.on("error", reject);
});

function serveFile(req, res, it) {
  const l = L(it.key);
  let size;
  try { size = fs.statSync(it.file).size; } catch { res.writeHead(404); return res.end(); }
  const type = MIME[path.extname(it.file).toLowerCase()] || "application/octet-stream";
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || "");
  let start = 0, end = size - 1, code = 200;
  if (m) { start = m[1] ? Number(m[1]) : size - Number(m[2]); end = m[1] && m[2] ? Number(m[2]) : size - 1; code = 206; }
  if (start >= size || start > end) { res.writeHead(416, { "content-range": `bytes */${size}` }); return res.end(); }
  const headers = { "content-type": type, "accept-ranges": "bytes", "content-length": end - start + 1, "access-control-allow-origin": "*" };
  if (code === 206) headers["content-range"] = `bytes ${start}-${end}/${size}`;
  res.writeHead(code, headers);
  if (req.method === "HEAD") return res.end();
  l.reads++; l.lastRead = Date.now(); l.left = false;
  if (it.tvWatchedAt) { it.tvLastAt = Date.now(); save(); } // watched on the TV, played here now: not yet deleted
  const s = fs.createReadStream(it.file, { start, end });
  let counted = false;
  const done = () => { if (counted) return; counted = true; l.reads = Math.max(0, l.reads - 1); l.lastRead = Date.now(); };
  s.on("error", () => { res.destroy(); done(); }); // e.g. file locked or removed mid-read
  s.pipe(res);
  s.on("close", done); res.on("close", () => { s.destroy(); done(); });
}

function addonStreams(id) {
  const off = new Set(state.disabledTypes || []);
  return Object.values(state.items).filter((it) => it.status === "done" && it.videoId === id && !off.has(path.extname(it.file).slice(1).toLowerCase())).map((it) => ({
    url: `http://127.0.0.1:48760/dl/file/${it.key}${path.extname(it.file).toLowerCase()}`,
    name: `📁 Downloaded${it.quality ? "\n" + it.quality : ""}`,
    description: `${it.release || it.filename}\n💾 ${(it.size / 1024 ** 3).toFixed(2)} GB · plays from ${path.dirname(it.file)}`,
    behaviorHints: { filename: it.filename, bingeGroup: "downloadahead" },
  }));
}

const MANIFEST = {
  id: "local.downloadahead", version: "1.0.0", name: "Download Ahead",
  description: "Episodes you downloaded ahead with the Download Ahead plugin. They're deleted after you watch them.",
  resources: ["stream"], types: ["movie", "series"], idPrefixes: ["tt"], catalogs: [],
};

// Queues one download (from the plugin, or from the TV add-on). Returns { item } or { error }.
function addItem(body) {
  if (!state.folder) return { error: "Choose a download folder first" };
  const hash = String(body.infoHash || "").toLowerCase();
  const isTorrent = /^[0-9a-f]{40}$/.test(hash) && Number.isInteger(body.fileIdx);
  const isUrl = /^https?:\/\//i.test(body.url || "");
  if ((!isTorrent && !isUrl) || !body.videoId) return { error: "missing stream or episode" };
  const key = crypto.createHash("sha1").update(body.videoId + "|" + (isTorrent ? hash + ":" + body.fileIdx : body.url)).digest("hex").slice(0, 16);
  if (!state.items[key]) {
    const filename = safeName(body.filename || (body.title || body.videoId) + ".mkv");
    // Trackers that came with the stream (Torrentio lists them), for prepTorrent().
    const sources = Array.isArray(body.sources) ? body.sources.map(String).filter((s) => /^(tracker:(udp|https?):\/\/|dht:)/.test(s) && s.length < 300).slice(0, 40) : [];
    state.items[key] = {
      key, videoId: String(body.videoId), metaId: String(body.metaId || ""), type: body.type === "movie" ? "movie" : "series",
      title: String(body.title || body.videoId).slice(0, 200), release: String(body.release || "").slice(0, 300),
      quality: String(body.quality || "").slice(0, 40), filename,
      file: path.join(state.folder, safeName(body.show || "Stremio"), filename),
      ...(isTorrent ? { infoHash: hash, fileIdx: body.fileIdx, ...(sources.length ? { sources } : {}) } : { url: body.url }),
      ...(body.remote ? { remote: true, from: String(body.from || "TV").slice(0, 40) } : {}),
      size: Number(body.size) || 0, done: 0, status: "queued", error: "", addedAt: Date.now(),
    };
    save();
  }
  pump();
  return { item: state.items[key] };
}

// ---------------------------------------------------------------- TV add-on (downloads from the TV or phone)
// The "Personal Downloads" add-on (it runs on another machine on the network, and isn't
// released yet; `remote` is off without it) shows "⬇ Download" streams on the TV and phone. Picking one leaves a request on the
// add-on, and this helper collects it: every 15 s it asks the add-on for new requests, queues them
// like any other download (marked `remote`), and sends back how every download is doing, so the TV
// can show "Downloading 40%". The PC never has to accept connections from the network.
//
// If Stremio is closed, the torrent engine isn't running, so vpn.mjs's background() starts it on its
// own: VPN on first, then only the streaming server, and both off once the requests from the TV are
// done ("Download from my TV even when Stremio is closed" in the shortcut window).
const POLL_MS = 15_000;
const remoteInfo = { lastOk: 0, lastError: "", started: 0 };
const remoteBase = () => String(state.remote?.url || "").trim().replace(/\/manifest\.json$/, "").replace(/\/+$/, "");
const remotePending = () => Object.values(state.items).filter((it) => it.remote && PENDING.includes(it.status) && !/limit|^Paused/i.test(it.error || "")).length;
function httpJson(method, url, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(url), lib = u.protocol === "https:" ? https : http, data = body === undefined ? null : JSON.stringify(body);
    const r = lib.request(u, { method, agent: false, timeout: 10000, headers: { "user-agent": "strem-plus-helper", ...(data ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) } : {}) } }, (res) => {
      let s = ""; res.setEncoding("utf8"); res.on("data", (c) => { s += c; if (s.length > 2_000_000) r.destroy(); });
      res.on("end", () => { if (res.statusCode >= 300) return reject(new Error("the add-on answered HTTP " + res.statusCode)); try { resolve(s ? JSON.parse(s) : {}); } catch { reject(new Error("the add-on sent something that isn't JSON")); } });
    });
    r.on("error", (e) => reject(new Error(e.code === "ENOTFOUND" || e.code === "ECONNREFUSED" || e.code === "EHOSTUNREACH" ? "can't reach the add-on" : e.message)));
    r.on("timeout", () => r.destroy(new Error("the add-on didn't answer")));
    r.end(data || undefined);
  });
}
let polling = false, tvWatchingAt = 0;
async function remoteTick() {
  const base = remoteBase();
  if (!state.remote?.enabled || !/^https?:\/\//i.test(base) || polling) return;
  polling = true;
  try {
    const q = await httpJson("GET", base + "/pc/queue");
    tvWatchingAt = q.watching ? Date.now() : 0;
    for (const p of Array.isArray(q.played) ? q.played : []) await tvPlayed(p);
    const taken = [], rejected = [];
    let blocked = "";
    for (const r of Array.isArray(q.requests) ? q.requests : []) {
      const res = addItem({ ...r, remote: true });
      if (res.item) { taken.push(r.id); logLine(`TV add-on: queued ${res.item.title}`); }
      else if (/folder/i.test(res.error)) blocked = res.error; // left on the add-on until a folder is chosen
      else rejected.push({ id: r.id, error: res.error });
    }
    const items = Object.values(state.items).sort((a, b) => rank(a) - rank(b)).map((it) => ({
      key: it.key, videoId: it.videoId, metaId: it.metaId, type: it.type, title: it.title, status: it.status, remote: !!it.remote,
      pct: it.size ? Math.min(100, Math.floor(((it.done || 0) / it.size) * 100)) : 0, error: it.status === "waiting" || it.error === NO_PEERS_MSG ? it.error : "", file: relOf(it),
      infoHash: it.infoHash, fileIdx: it.fileIdx }));
    await httpJson("POST", base + "/pc/sync", { taken, rejected, items, pc: os.hostname(), vpn: vpn.up, engineUp: await engineUp(), folder: !!state.folder });
    remoteInfo.lastOk = Date.now(); remoteInfo.lastError = blocked;
  } catch (e) { remoteInfo.lastError = String(e.message || e).slice(0, 160); }
  finally { polling = false; }
  startBackground().catch(() => {});
}
setInterval(remoteTick, POLL_MS).unref();
setTimeout(remoteTick, 2000);

// The Strem+ shortcut, its settings and the VPN: see vpn.mjs.
const update = createUpdate({ here: HERE });
const vpnSetup = createVpn({
  getState: () => state, save, vpnUp, here: HERE, ffmpeg: FF,
  // Before a session ends: collect requests from the TV that are waiting on the add-on, so they count.
  pollRemote: () => remoteTick(),
  // Paused downloads count: a plain pause keeps the session (VPN and streaming server stay on, so
  // resuming is instant); "Pause downloads and turn off the VPN" ends it (vpn.mjs pauseAndOff()).
  pendingCount: () => Object.values(state.items).filter((it) => PENDING.includes(it.status) && !/limit/i.test(it.error || "")).length,
  pause: (on) => setPaused(on),
  // After "New VPN server": downloads waiting out a retry (stuck on the old server) start again now.
  retryNow: () => { for (const it of Object.values(state.items)) if (PENDING.includes(it.status) && !running.has(it.key) && it.error !== PAUSED_MSG && !/limit/i.test(it.error || "")) it.retryAt = 0; save(); setImmediate(pump); },
});
function stremioRunning() {
  if (process.platform !== "win32") return Promise.resolve(false);
  return new Promise((resolve) => {
    const p = spawn("tasklist.exe", ["/FI", "IMAGENAME eq Stremio Enhanced.exe", "/NH"], { windowsHide: true });
    let out = ""; p.stdout.on("data", (d) => (out += d));
    p.on("error", () => resolve(false)); p.on("close", () => resolve(/Stremio Enhanced\.exe/i.test(out)));
  });
}
async function startBackground() {
  if (!remotePending() || Date.now() - remoteInfo.started < 5 * 60_000) return;
  if ((await engineUp()) || (await stremioRunning())) return;
  remoteInfo.started = Date.now();
  vpnSetup.background().catch(() => {});
}

// Returns true if it handled the request.
export async function handle(req, res, u, headers, origin) {
  const p = u.pathname;
  if (p === "/addon/manifest.json") { res.writeHead(200, { ...headers, "access-control-allow-origin": "*" }); res.end(JSON.stringify(MANIFEST)); return true; }
  let m = p.match(/^\/addon\/stream\/(movie|series)\/(.+)\.json$/);
  if (m) { res.writeHead(200, { ...headers, "access-control-allow-origin": "*" }); res.end(JSON.stringify({ streams: addonStreams(decodeURIComponent(m[2])) })); return true; }
  m = p.match(/^\/dl\/file\/([0-9a-f]{16})(?:\.[a-z0-9]{1,5})?$/);
  if (m) { const it = state.items[m[1]]; if (!it || !["done", "watched"].includes(it.status)) { res.writeHead(404); res.end(); } else serveFile(req, res, it); return true; }
  if (p === "/vpn/state" && req.method === "GET") {
    res.writeHead(200, headers); res.end(JSON.stringify(await vpnSetup.state())); return true;
  }
  if (!p.startsWith("/dl/") && !p.startsWith("/vpn/") && !p.startsWith("/update/")) return false;

  const send = (code, obj) => { res.writeHead(code, headers); res.end(JSON.stringify(obj)); };
  if (p === "/update/state" && req.method === "GET") { await update.handle(p, "GET", send); return true; }
  if (p === "/dl/state" && req.method === "GET") {
    let free = null;
    if (state.folder) { try { const sf = await fsp.statfs(state.folder); free = sf.bavail * sf.bsize; } catch {} }
    send(200, { folder: state.folder, free, autoDelete: state.autoDelete !== false, convertToMp4: state.convertToMp4 !== false, disabledTypes: state.disabledTypes || [], audioLang: state.audioLang || "eng", parallel: parallel(), maxParallel: MAX_PARALLEL, sizeLimitGB: Number(state.sizeLimitGB) || 0, usedBytes: usedBytes(), canConvert: !!FF, targets: FF ? Object.keys(TARGETS) : [],
      requireVpn: state.requireVpn !== false, vpn: Date.now() - vpn.at < 30_000 ? vpn.up : await vpnUp(), paused: !!state.paused, vpnSession: vpnSetup.session().phase, vpnControl: vpnSetup.control(), trayStay: state.vpnSetup?.trayStay !== false, customDiscord: state.vpnSetup?.debugPort !== false,
      remote: { enabled: !!state.remote?.enabled, url: state.remote?.url || "", lastOk: remoteInfo.lastOk, lastError: remoteInfo.lastError }, remotePending: remotePending(),
      check: state.check || null, detecting: !!detecting, checkPending: Object.values(state.items).filter((it) => checkable(it) && !it.audioChecked).length, engineUp: await engineUp(), items: Object.values(state.items).sort((a, b) => rank(a) - rank(b)).map(publicItem) });
    return true;
  }
  // Folder browser for the in-app folder picker (a Windows dialog can't appear over Stremio's
  // fullscreen window). Lists drives when no path is given.
  if (p === "/dl/browse" && req.method === "GET") {
    const fromStremio = origin === "https://web.stremio.com" || (!origin && /\bstremio-enhanced\//i.test(req.headers["user-agent"] || ""));
    if (!fromStremio) return send(403, { error: "forbidden" }), true;
    const want = u.searchParams.get("path") || "";
    if (!want) {
      const drives = [];
      for (const l of "CDEFGHIJKLMNOPQRSTUVWXYZ") { try { await fsp.access(l + ":\\"); drives.push({ name: l + ":", path: l + ":\\" }); } catch {} }
      const home = process.env.USERPROFILE || "";
      const quick = ["Videos", "Downloads", "Desktop"].map((n) => ({ name: n, path: path.join(home, n) })).filter((q) => fs.existsSync(q.path));
      return send(200, { path: "", parent: null, dirs: [...quick, ...drives] }), true;
    }
    try {
      const abs = path.resolve(want);
      const entries = await fsp.readdir(abs, { withFileTypes: true });
      const dirs = entries.filter((e) => e.isDirectory() && !/^[.$]/.test(e.name) && !/^(System Volume Information|Recovery|PerfLogs|Config\.Msi)$/i.test(e.name))
        .map((e) => ({ name: e.name, path: path.join(abs, e.name) })).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
      const root = path.parse(abs).root;
      let free = null; try { const sf = await fsp.statfs(abs); free = sf.bavail * sf.bsize; } catch {}
      return send(200, { path: abs, parent: abs === root ? "" : path.dirname(abs), dirs, free }), true;
    } catch (e) { return send(400, { error: e.code === "EPERM" || e.code === "EACCES" ? "No access to that folder" : "Can't open that folder" }), true; }
  }

  // Everything below changes things on disk: only Stremio may ask. Web pages in a normal browser
  // always send an Origin on these requests and can't remove it, so: web.stremio.com, or no
  // Origin from Stremio Enhanced (its webSecurity:false window sends none; its user agent says
  // "stremio-enhanced/").
  const fromStremio = origin === "https://web.stremio.com" ||
    (!origin && (/\bstremio-enhanced\//i.test(req.headers["user-agent"] || "") || !!req.headers["x-strem-plus"]));
  if (req.method !== "POST" || !fromStremio) { send(403, { error: "forbidden" }); return true; }
  const body = await readBody(req).catch(() => null);
  if (!body) { send(400, { error: "bad JSON" }); return true; }

  if (p.startsWith("/vpn/")) { await vpnSetup.handle(p, body, send); return true; }
  if (p.startsWith("/update/")) { await update.handle(p, "POST", send); return true; }
  if (p === "/dl/set-folder") {
    try {
      const abs = path.resolve(String(body.path || ""));
      if (!(await fsp.stat(abs)).isDirectory()) throw new Error();
      // Make sure we can write there.
      const probe = path.join(abs, `.downloadahead-${process.pid}.tmp`);
      await fsp.writeFile(probe, ""); await fsp.unlink(probe);
      state.folder = abs; save();
      send(200, { folder: abs });
      detect().catch(() => {}); // downloads already in that folder show up on the list

    } catch { send(400, { error: "Can't save to that folder (it doesn't exist or isn't writable)" }); }
    return true;
  }
  if (p === "/dl/mkdir") {
    try {
      const name = safeName(body.name || "");
      if (!name || name === "video") throw new Error();
      const abs = path.join(path.resolve(String(body.path || "")), name);
      await fsp.mkdir(abs, { recursive: false });
      send(200, { path: abs });
    } catch (e) { send(400, { error: e.code === "EEXIST" ? "A folder with that name already exists" : "Couldn't create that folder" }); }
    return true;
  }
  if (p === "/dl/open-folder") {
    // Opens the download folder in Explorer, or selects one download's file.
    const it = body.key ? state.items[body.key] : null;
    let args = null;
    if (it && fs.existsSync(it.file)) args = ["/select,", it.file];
    else if (state.folder && fs.existsSync(state.folder)) args = [state.folder];
    if (!args) return send(404, { error: "folder not found" }), true;
    spawn("explorer.exe", args, { detached: true, stdio: "ignore" }).unref();
    send(200, { ok: true });
    return true;
  }
  if (p === "/dl/add") {
    const r = addItem(body);
    if (r.error) return send(400, { error: r.error }), true;
    send(200, publicItem(r.item));
    return true;
  }
  if (p === "/dl/move-many") {
    // Selected downloads moved together. "up"/"down": each one steps past the nearest download that
    // isn't selected (so a selected block moves as one). "top"/"bottom": the block goes to that end,
    // keeping its order.
    const sel = new Set((Array.isArray(body.keys) ? body.keys : []).map(String));
    const queue = Object.values(state.items).filter((x) => PENDING.includes(x.status)).sort((a, b) => rank(a) - rank(b));
    if (!queue.some((x) => sel.has(x.key)) || !["up", "down", "top", "bottom"].includes(body.to)) return send(404, { error: "nothing to move" }), true;
    let q = queue.slice();
    if (body.to === "top" || body.to === "bottom") {
      const picked = q.filter((x) => sel.has(x.key)), rest = q.filter((x) => !sel.has(x.key));
      q = body.to === "top" ? [...picked, ...rest] : [...rest, ...picked];
    } else if (body.to === "up") {
      for (let i = 1; i < q.length; i++) if (sel.has(q[i].key) && !sel.has(q[i - 1].key)) [q[i - 1], q[i]] = [q[i], q[i - 1]];
    } else {
      for (let i = q.length - 2; i >= 0; i--) if (sel.has(q[i].key) && !sel.has(q[i + 1].key)) [q[i], q[i + 1]] = [q[i + 1], q[i]];
    }
    const base = Math.min(...queue.map(rank));
    q.forEach((x, n) => { x.order = base + n; });
    save();
    send(200, { order: q.map((x) => x.key) });
    return true;
  }
  if (p === "/dl/remove") {
    const it = state.items[body.key];
    if (!it) return send(404, { error: "not found" }), true;
    it.cancelled = true;
    live[it.key]?.req?.destroy();
    live[it.key]?.out?.destroy(); // close the .part file so it can be deleted right away
    setTimeout(async () => {
      try { await removeFiles(it); delete state.items[it.key]; delete live[it.key]; save(); }
      catch { it.status = "watched"; it.watchedAt = 0; L(it.key).left = true; save(); } // locked: the sweep finishes it
    }, 300);
    send(200, { ok: true });
    return true;
  }
  if (p === "/dl/settings") {
    if (typeof body.autoDelete === "boolean") { state.autoDelete = body.autoDelete; if (!body.autoDelete) Object.values(state.items).forEach(tvForget); }
    if (typeof body.convertToMp4 === "boolean") state.convertToMp4 = body.convertToMp4;
    if (Array.isArray(body.disabledTypes)) state.disabledTypes = [...new Set(body.disabledTypes.map(String).filter((t) => /^[a-z0-9]{2,5}$/.test(t)))];
    if (typeof body.audioLang === "string" && /^(first|[a-z]{2,3})$/.test(body.audioLang)) state.audioLang = body.audioLang;
    // Lowering it doesn't stop running downloads; it just waits for them before starting more.
    if (Number.isInteger(body.parallel) && body.parallel >= 1 && body.parallel <= MAX_PARALLEL) { state.parallel = body.parallel; setImmediate(pump); }
    if (Number.isInteger(body.sizeLimitGB) && body.sizeLimitGB >= 0 && body.sizeLimitGB <= 100000) { state.sizeLimitGB = body.sizeLimitGB; setImmediate(pump); }
    if (typeof body.requireVpn === "boolean") { state.requireVpn = body.requireVpn; setImmediate(pump); }
    if (typeof body.paused === "boolean" && body.paused !== !!state.paused) { setPaused(body.paused); if (!body.paused) vpnSetup.resumed().catch(() => {}); }
    if (body.remote && typeof body.remote === "object") {
      const url = String(body.remote.url ?? state.remote?.url ?? "").trim().slice(0, 300);
      state.remote = { enabled: !!body.remote.enabled && /^https?:\/\//i.test(url), url: /^https?:\/\//i.test(url) ? url : "" };
      setImmediate(remoteTick);
    }
    if (optimizing && state.items[optimizing] && targetOf(state.items[optimizing]) !== state.items[optimizing].optimizing) optChild?.kill();
    save();
    send(200, { autoDelete: state.autoDelete, convertToMp4: state.convertToMp4, disabledTypes: state.disabledTypes, audioLang: state.audioLang, parallel: parallel(), sizeLimitGB: Number(state.sizeLimitGB) || 0,
      requireVpn: state.requireVpn !== false, paused: !!state.paused, remote: { ...remoteInfo, enabled: !!state.remote?.enabled, url: state.remote?.url || "" } });
    return true;
  }
  if (p === "/dl/keep") {
    const it = state.items[body.key];
    if (!it) return send(404, { error: "not found" }), true;
    it.keep = !!body.keep;
    if (it.keep) tvForget(it);
    // Kept while waiting to be deleted: undo the pending delete.
    if (it.keep && it.status === "watched" && fs.existsSync(it.file)) { it.status = "done"; it.watched = true; }
    save();
    send(200, publicItem(it));
    return true;
  }
  if (p === "/dl/move") {
    // Reorder the queue: "up", "down", "top" or "bottom" among downloads that haven't finished.
    // A download that's already running keeps going; the order decides which one starts next.
    const it = state.items[body.key];
    const queue = Object.values(state.items).filter((x) => PENDING.includes(x.status)).sort((a, b) => rank(a) - rank(b));
    const i = queue.indexOf(it);
    if (!it || i < 0 || !["up", "down", "top", "bottom"].includes(body.to)) return send(404, { error: "not found" }), true;
    queue.splice(i, 1);
    const j = body.to === "top" ? 0 : body.to === "bottom" ? queue.length : body.to === "up" ? Math.max(0, i - 1) : Math.min(queue.length, i + 1);
    queue.splice(j, 0, it);
    const base = Math.min(...queue.map(rank));
    queue.forEach((x, n) => { x.order = base + n; });
    save();
    send(200, { order: queue.map((x) => x.key) });
    return true;
  }
  if (p === "/dl/check") {
    // "Check files" on the Downloads page: first add downloads in the folder that aren't on the list,
    // then check every MP4/MOV file's audio again (repairs what's damaged).
    state.check = { at: Date.now(), total: 0, found: 0, fixed: 0, detecting: true };
    let found = { added: 0, unmatched: [] };
    try { found = await detect(); } catch {}
    const items = Object.values(state.items).filter(checkable);
    for (const it of items) it.audioChecked = false;
    state.check = { at: Date.now(), total: items.length, found: 0, fixed: 0, added: found.added, unmatched: found.unmatched.slice(0, 20) };
    save();
    send(200, { total: items.length, added: found.added, unmatched: found.unmatched });
    return true;
  }
  if (p === "/dl/format") {
    // "original": leave the file as it is; "mp4"/"mov"/"mkv": convert it to that file type.
    const it = state.items[body.key];
    if (!it || !(body.format === "original" || TARGETS[body.format])) return send(404, { error: "not found" }), true;
    it.format = body.format;
    if (it.optimized === "failed" || it.optimized === "skipped") { it.optimized = false; it.optimizeError = ""; } // try again
    if (optimizing === it.key && it.optimizing !== targetOf(it)) optChild?.kill(); // changed their mind mid-way
    save();
    send(200, publicItem(it));
    return true;
  }
  if (p === "/dl/watched" || p === "/dl/left") {
    let n = 0;
    for (const it of Object.values(state.items)) {
      if (it.videoId !== body.videoId) continue;
      n++;
      if (p === "/dl/watched") {
        if (it.keep || state.autoDelete === false) {
          // Not deleting: just remember it was watched.
          if (!it.watched) { it.watched = true; it.watchedAt = Date.now(); }
        } else if (it.status !== "watched") {
          it.cancelled = it.status !== "done"; live[it.key]?.req?.destroy(); it.status = "watched"; it.watchedAt = Date.now();
        }
      } else L(it.key).left = true;
    }
    if (n) { save(); sweep(); }
    send(200, { ok: true, matched: n });
    return true;
  }
  send(404, { error: "not found" });
  return true;
}
