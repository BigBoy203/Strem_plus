/**
 * @name DownloadAhead
 * @description Download episodes ahead and watch them from your disk with no buffering. Needs the Strem+ helper (see GitHub).
 * @updateUrl https://raw.githubusercontent.com/BigBoy203/Strem_plus/main/manual/plugins/download-ahead.plugin.js
 * @source https://github.com/BigBoy203/Strem_plus
 * @version 1.16.0
 * @author BigBoy203
 */

(() => {
  "use strict";

  // The downloading, file serving and deleting happen in the Strem+ helper (helper/downloads.mjs),
  // and the Strem+ shortcut's work in helper/vpn.mjs. This plugin is the UI, and tells the helper
  // when an episode has been watched.
  //
  // What's in this file, in order:
  //   helpers ............ small utilities, the helper API, settings (⚙ list, VPN app, Discord choice)
  //   UI ................. the styles, the player's download pop-up ("bubble")
  //   toast .............. "downloaded copy ready"
  //   episode list ....... download buttons on episodes
  //   play from disk ..... "play from disk or torrent?"
  //   stream list ........ download buttons on streams (and hiding the TV add-on's rows)
  //   season download .... the Season button
  //   folder picker ...... the in-app folder picker
  //   Downloads page ..... the sidebar page: Personal Downloads (cards, show pages, select mode),
  //                        Download Streams (the queue), the Strem+ desktop shortcut window
  //   top bar button ..... the download count + speed next to fullscreen, with its hover card
  //   player button ...... the download button in the player
  //   route tracking ..... watched detection (90 %), opening/closing things as you move around
  const HELPER = "http://127.0.0.1:48760";
  const ADDON_URL = HELPER + "/addon/manifest.json";
  const ID = "dlahead";
  const WATCHED_AT = 0.9; // fraction of the episode that counts as watched

  const state = {
    open: false,
    route: "", player: null,     // parsed player route
    next: null, nextErr: "",     // { video, streams, pick, show }
    dl: null, helperDown: false, // helper /dl/state
    watchedSent: new Set(),
    toastFor: "", toastDismissed: new Set(),
  };

  // ------------------------------------------------------------------ helpers
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const bytes = (b) => {
    if (!b) return "—";
    const u = ["B", "KB", "MB", "GB", "TB"]; let i = 0;
    while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
    return b.toFixed(i >= 3 ? 2 : i ? 1 : 0) + " " + u[i];
  };
  const onPlayer = () => location.hash.startsWith("#/player/");
  // Position and length from whichever player is in use: web.stremio.com's <video>, or Stremio
  // Enhanced 1.3's built-in mpv player, which draws on a <canvas> (no <video>) and is read through
  // StremioEnhancedAPI.player.getState(). Without this, "Delete after watching" never fired under mpv.
  async function playback() {
    const v = document.querySelector("video");
    const standIn = v && (v.classList.contains("stremio-shell-bridge-video") || "__enhancedMainPatched" in v); // mpv's stand-in <video>
    if (v && !standIn && (v.currentSrc || v.src)) return { time: v.currentTime, duration: v.duration, paused: v.paused };
    const pl = window.StremioEnhancedAPI?.player;
    const st = pl?.getState ? await Promise.race([Promise.resolve().then(() => pl.getState()).catch(() => null), new Promise((r) => setTimeout(() => r(null), 1500))]) : null;
    if (st?.path) return { time: Number(st.time) || 0, duration: Number(st.duration) || 0, paused: !!st.paused };
    return v && (v.currentSrc || v.src) ? { time: v.currentTime, duration: v.duration, paused: v.paused } : null;
  }
  const epLabel = (v) => (v?.season != null && v?.episode != null ? `S${v.season}E${v.episode}` : "");

  async function api(path, body) {
    const r = await fetch(HELPER + path, body === undefined ? { cache: "no-store" } : {
      // text/plain keeps this a "simple" request (no CORS preflight); the helper parses it as JSON.
      method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify(body),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || "HTTP " + r.status);
    return j;
  }

  // #/player/<stream>/<streamAddon>/<metaAddon>/<type>/<metaId>/<videoId>
  async function parsePlayer() {
    const parts = location.hash.split("/");
    if (parts[1] !== "player") return null;
    let stream = null;
    try {
      const bin = Uint8Array.from(atob(decodeURIComponent(parts[2])), (c) => c.charCodeAt(0));
      stream = JSON.parse(await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream("deflate"))).text());
    } catch (_) {}
    const dec = (s) => { try { return decodeURIComponent(s || ""); } catch (_) { return ""; } };
    return {
      parts, stream,
      streamAddon: dec(parts[3]), metaAddon: dec(parts[4]),
      type: dec(parts[5]), metaId: dec(parts[6]), videoId: dec(parts[7]),
    };
  }

  async function encodeStream(stream) {
    const data = new TextEncoder().encode(JSON.stringify(stream));
    const buf = await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer();
    let s = ""; new Uint8Array(buf).forEach((b) => (s += String.fromCharCode(b)));
    return btoa(s);
  }

  const resource = (addonUrl, res, type, id) => addonUrl.replace(/\/manifest\.json$/, `/${res}/${type}/${encodeURIComponent(id)}.json`);

  function streamInfo(s) {
    const d = s.description || s.title || "";
    const lines = d.split("\n").map((l) => l.trim()).filter(Boolean);
    const sz = d.match(/💾\s*([\d.]+)\s*(KB|MB|GB|TB)/i);
    return {
      release: lines.find((l) => !/^(👤|💾|⚙)/u.test(l)) || "",
      quality: (s.name || "").split("\n").slice(1).join(" ").trim(),
      seeders: d.match(/👤\s*([\d,]+)/)?.[1],
      size: sz ? Number(sz[1]) * 1024 ** { KB: 1, MB: 2, GB: 3, TB: 4 }[sz[2].toUpperCase()] : 0,
    };
  }

  // Finds the next episode and, like Stremio's autoplay, the same release for it (same bingeGroup,
  // or the same torrent).
  async function findNext() {
    const p = state.player;
    state.next = null; state.nextErr = "";
    if (!p || p.type !== "series" || !p.metaAddon || !p.streamAddon) { state.nextErr = p?.type === "movie" ? "movie" : "Can't tell what's playing."; return; }
    try {
      const meta = (await (await fetch(resource(p.metaAddon, "meta", p.type, p.metaId))).json()).meta;
      const vids = (meta.videos || []).filter((v) => v.season != null && v.episode != null)
        .sort((a, b) => (a.season || 1e9) - (b.season || 1e9) || a.episode - b.episode);
      const i = vids.findIndex((v) => v.id === p.videoId);
      const video = i >= 0 ? vids.slice(i + 1).find((v) => v.season !== 0 || vids[i].season === 0) : null;
      if (!video) { state.nextErr = "This is the last episode."; return; }
      const streams = (await (await fetch(resource(p.streamAddon, "stream", p.type, video.id))).json()).streams || [];
      const cur = p.stream || {};
      const pick = streams.find((s) => cur.behaviorHints?.bingeGroup && s.behaviorHints?.bingeGroup === cur.behaviorHints.bingeGroup)
        || streams.find((s) => cur.infoHash && s.infoHash === cur.infoHash)
        || null;
      state.next = { video, streams, pick, show: meta.name || "" };
    } catch (e) { state.nextErr = "Couldn't look up the next episode."; }
  }

  async function refreshDownloads() {
    try { state.dl = await api("/dl/state"); state.helperDown = false; pushSettings(); }
    catch (_) { state.helperDown = true; }
    // The shortcut window's data (/vpn/state), only while that window is open (older helpers don't have it).
    if (!state.helperDown && state.scOpen && document.getElementById(PAGE_ID)) {
      try { state.vpn = await api("/vpn/state"); } catch (_) { state.vpn = null; }
    }
    // The version under the page's title (/update/state): only while the page is open, and not on every refresh.
    if (!state.helperDown && document.getElementById(PAGE_ID) && Date.now() - (state.updAt || 0) > (state.upd?.busy ? 1500 : 20_000)) {
      state.updAt = Date.now();
      try { state.upd = await api("/update/state"); } catch (_) { state.upd = null; } // an older helper doesn't have it
    }
  }
  // Newer version numbers than ours, like 1.10.0 over 1.9.2.
  const newerThan = (a, b) => { const x = String(a).split(".").map(Number), y = String(b).split(".").map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
  function versionHtml() {
    const u = state.upd; if (!u?.version || state.helperDown) return "";
    if (!u.updates) return `Version: ${esc(u.version)}`; // looking for updates is switched off (version.json)
    const link = (act, text) => `<a class="dp-link dp-tablink" data-act="${act}">${text}</a>`;
    const more = u.busy === "checking" ? "Checking…" : u.busy === "updating" ? "Downloading the update…" : u.busy === "installing" ? "The setup window is updating Strem+"
      : u.latest && newerThan(u.latest, u.version) ? link("updrun", `Update to ${esc(u.latest)}`)
      : `${u.error ? esc(u.error) + " " : state.updAsked ? (u.latest ? "Up to date" : "No updates published yet") + " · " : ""}${link("updcheck", "Check for updates")}`;
    return `Version: ${esc(u.version)} · ${more}`;
  }

  // Settings in Stremio Enhanced's Plugins list (the ⚙ next to DownloadAhead). The helper does the
  // work, so each one is sent to it (again whenever it differs, e.g. after the helper was reinstalled).
  // - Preferred audio language: converting to MP4 keeps one audio track.
  // - Download limit: the most all downloads may take together; new ones wait for room.
  const AUDIO_LANGS = [["eng", "English"], ["spa", "Spanish"], ["fre", "French"], ["ger", "German"], ["ita", "Italian"],
    ["por", "Portuguese"], ["rus", "Russian"], ["jpn", "Japanese"], ["kor", "Korean"], ["chi", "Chinese"], ["hin", "Hindi"],
    ["ara", "Arabic"], ["dut", "Dutch"], ["pol", "Polish"], ["tur", "Turkish"], ["swe", "Swedish"], ["ukr", "Ukrainian"],
    ["first", "Whatever the release lists first"]];
  const langName = (code) => (AUDIO_LANGS.find(([c]) => c === code) || [])[1] || code;
  const SIZE_LIMITS = [0, 25, 50, 100, 150, 200, 300, 500, 750, 1000, 2000];
  const limitName = (gb) => (!gb ? "No limit" : gb >= 1000 ? `${gb / 1000} TB` : `${gb} GB`);
  // What the settings say (null until read); values from the ⚙ dialog arrive as strings.
  // - requireVpn: torrents only download while a VPN is connected (the helper checks).
  // - remote: the TV add-on ("Personal Downloads"): the helper collects the downloads picked on the
  //   TV or phone from it and reports progress back. It isn't released yet, so it has no switch in the
  //   settings and stays off unless "tvAddon" is true in download-ahead.plugin.json.
  const wanted = { audioLang: null, sizeLimitGB: null, requireVpn: null, remote: null };
  const opts = { tvAddon: null, tvUrl: "", vpnApp: undefined, vpnServer: "", customDiscord: undefined }; // tvAddon null until the settings are read
  let pushing = false;
  const same = (a, b) => (a && typeof a === "object" ? JSON.stringify([a.enabled, a.url]) === JSON.stringify([b?.enabled, b?.url]) : a === b);
  async function pushSettings() {
    if (pushing || !state.dl) return;
    if (opts.tvAddon !== null) wanted.remote = { enabled: !!opts.tvAddon && !!tvAddonUrl(), url: tvAddonUrl() };
    // Only a helper that knows a setting reports it; an older one would be asked forever.
    const diff = Object.fromEntries(Object.entries(wanted).filter(([k, v]) => v !== null && k in state.dl && !same(v, state.dl[k])));
    if (!Object.keys(diff).length) return;
    pushing = true;
    try { Object.assign(state.dl, await api("/dl/settings", diff)); } catch (_) {}
    pushing = false;
  }
  const bool = (v, d) => (v === undefined || v === null || v === "" ? d : v === true || v === "true");
  function readSettings(s) {
    if (s?.audioLang) wanted.audioLang = String(s.audioLang);
    if (s?.sizeLimitGB != null && s.sizeLimitGB !== "") wanted.sizeLimitGB = Number(s.sizeLimitGB) || 0;
    wanted.requireVpn = bool(s?.requireVpn, true);
    if (s?.tvAddon != null) opts.tvAddon = bool(s.tvAddon, false);
    if (s?.tvAddonUrl != null) opts.tvUrl = String(s.tvAddonUrl).trim();
    if (s && "vpnApp" in s) { opts.vpnApp = s.vpnApp ? String(s.vpnApp) : undefined; opts.vpnServer = String(s.vpnServer || "").trim(); }
  }
  // "Your VPN app" is set in the ⚙ settings, but the helper keeps the value it uses (vpn.mjs). The
  // first time, the helper's choice is copied into the settings so they match; after that a change in
  // the settings is sent to the helper.
  async function syncVpnApp() {
    try {
      const v = await api("/vpn/state");
      if (opts.vpnApp === undefined) {
        opts.vpnApp = v.setup.app || "auto"; opts.vpnServer = v.setup.server || "";
        await SE?.saveSetting?.("vpnApp", opts.vpnApp); await SE?.saveSetting?.("vpnServer", opts.vpnServer);
        return;
      }
      if (opts.vpnApp !== v.setup.app || opts.vpnServer !== (v.setup.server || "")) state.vpn = await api("/vpn/settings", { app: opts.vpnApp, server: opts.vpnServer });
    } catch (_) {}
  }
  // "Use my Strem+ Discord status" (the shortcut window; the helper's debugPort setting). While it's
  // on, Stremio Enhanced's own Discord status is kept off, or the two fight over your status: its
  // setting (localStorage "discordrichpresence") is set to false, and its switch in Settings is turned
  // off (its own click handler stops it at once), greyed out and given a note.
  async function readDiscordChoice() {
    try { const v = state.vpn || (await api("/vpn/state")); opts.customDiscord = v.setup.debugPort !== false; } catch (_) {}
    enforceDiscord();
  }
  function enforceDiscord() {
    if (opts.customDiscord === undefined) return;
    const el = document.getElementById("discordrichpresence");
    if (opts.customDiscord) {
      if (el && el.classList.contains("checked")) el.click();
      if (localStorage.getItem("discordrichpresence") !== "false") localStorage.setItem("discordrichpresence", "false");
    }
    if (!el) return;
    el.style.pointerEvents = opts.customDiscord ? "none" : "";
    el.style.opacity = opts.customDiscord ? ".35" : "";
    // The note goes under the title, like Enhanced's own descriptions (e.g. "Close to system tray").
    const heading = el.closest(".enhanced-option")?.querySelector(".enhanced-option-heading");
    let note = document.querySelector(".da-drpnote");
    if (opts.customDiscord && !note && heading) {
      note = document.createElement("div"); note.className = "enhanced-option-description da-drpnote";
      note.textContent = "Off, because Strem+ shows your Discord status. Change it in Downloads › Strem+ desktop shortcut.";
      heading.appendChild(note);
    }
    if (!opts.customDiscord && note) note.remove();
  }
  setInterval(enforceDiscord, 1000);
  // The TV add-on's address: typed in the settings, or the installed add-on that says it takes
  // download requests (its manifest's stremPlusQueue) or is called "Personal Downloads".
  function tvAddonUrl() {
    if (/^https?:\/\//i.test(opts.tvUrl)) return opts.tvUrl.replace(/\/manifest\.json$/, "").replace(/\/+$/, "");
    try {
      const a = (JSON.parse(localStorage.getItem("profile")).addons || []).find((x) => x.manifest?.stremPlusQueue || /personal downloads/i.test(x.manifest?.name || ""));
      return a ? a.transportUrl.replace(/\/manifest\.json$/, "") : "";
    } catch (_) { return ""; }
  }
  const SE = typeof StremioEnhancedAPI !== "undefined" ? StremioEnhancedAPI : null;
  if (SE?.registerSettings) (async () => {
    // Stremio Enhanced keeps a plugin's settings list until the app quits and refuses a second one,
    // so after a page reload (or a plugin update) clear the old list first.
    try { await window.StremioEnhancedAPI?.clearRegisteredSettings?.("download-ahead"); } catch (_) {}
    try {
      await SE.registerSettings([
        { key: "audioLang", type: "select", label: "Preferred audio language",
          description: "When a download has several audio tracks (e.g. dubs), converting it to MP4 keeps this language. If it isn't there, the first track is kept.",
          defaultValue: "eng", options: AUDIO_LANGS.map(([value, label]) => ({ value, label })) },
        { key: "sizeLimitGB", type: "select", label: "Download limit",
          description: "The most space all your downloads may take together. When it's reached, new downloads wait in the queue until watched episodes are deleted.",
          defaultValue: "0", options: SIZE_LIMITS.map((gb) => ({ value: String(gb), label: limitName(gb) })) },
        { key: "requireVpn", type: "toggle", label: "Only download when the VPN is on",
          description: "Torrent downloads wait until a VPN is on, and pause if it drops (they carry on where they left off). Works with almost every VPN app. Don’t use a VPN? Switch this off.",
          defaultValue: true },
        { key: "vpnApp", type: "select", label: "Your VPN app",
          description: "The VPN app the Strem+ button turns on and off for you. “Find it for me” picks the one on this PC. If yours isn’t in the list, or you don’t use a VPN, leave this as it is.",
          defaultValue: "auto", options: [["auto", "Find it for me"], ["nordvpn", "NordVPN"], ["mullvad", "Mullvad"], ["pia", "Private Internet Access"], ["windscribe", "Windscribe"], ["expressvpn", "ExpressVPN (newer versions)"]].map(([value, label]) => ({ value, label })) },
        { key: "vpnServer", type: "input", label: "VPN server or location (optional)",
          description: "Leave this empty to let your VPN app choose. To always use one place, type its name the way your VPN app writes it. Two exceptions: Mullvad uses country codes, like us, and NordVPN should stay empty, because only its P2P servers allow torrents.",
          defaultValue: "" },
      ]);
    } catch (e) { console.warn("[DownloadAhead] settings:", e); }
    try {
      const get = async (k) => { try { return await SE.getSetting(k); } catch (_) { return undefined; } };
      readSettings({ audioLang: (await get("audioLang")) || "eng", sizeLimitGB: (await get("sizeLimitGB")) ?? "0",
        requireVpn: await get("requireVpn"), tvAddon: await get("tvAddon"), tvAddonUrl: await get("tvAddonUrl"),
        vpnApp: await get("vpnApp"), vpnServer: await get("vpnServer") });
      SE.onSettingsSaved?.((s) => { readSettings(s); Promise.all([pushSettings(), syncVpnApp()]).then(() => document.getElementById(PAGE_ID) && renderPage()); });
      syncVpnApp().then(readDiscordChoice);
      await refreshDownloads();
    } catch (e) { console.warn("[DownloadAhead] settings:", e); }
  })();

  const itemFor = (videoId) => (state.dl?.items || []).find((it) => it.videoId === videoId);

  async function startDownload(stream) {
    const n = state.next, p = state.player;
    if (!n || !stream) return;
    try {
      if (!state.dl?.folder) {
        if (!(await chooseFolder())) return;
      }
      const info = streamInfo(stream);
      await api("/dl/add", {
        infoHash: stream.infoHash, fileIdx: stream.fileIdx, url: stream.url,
        videoId: n.video.id, metaId: p.metaId, type: p.type,
        show: n.show, title: `${n.show} ${epLabel(n.video)}${n.video.name || n.video.title ? " · " + (n.video.name || n.video.title) : ""}`,
        filename: stream.behaviorHints?.filename || "", release: info.release, quality: info.quality, size: info.size,
      });
    } catch (e) { alertMsg(e.message); }
    await refreshDownloads(); render();
  }

  function alertMsg(m) {
    const b = document.getElementById(ID + "-bubble");
    const el = b?.querySelector(".da-err");
    if (el) { el.textContent = m; el.style.display = "block"; }
  }

  // ------------------------------------------------------------------ UI
  function injectCSS() {
    if (document.getElementById(ID + "-style")) return;
    const s = document.createElement("style"); s.id = ID + "-style";
    s.textContent = `
#${ID}-bubble{position:fixed;right:64px;bottom:120px;width:480px;max-width:calc(100vw - 32px);max-height:calc(100vh - 180px);overflow-y:auto;z-index:1000;
  background:var(--modal-background-color,#000);border-radius:12px;padding:24px;display:flex;flex-direction:column;gap:18px;color:var(--foreground-color-primary,rgba(255,255,255,.9));
  font-family:inherit;font-size:16px;box-shadow:0 21.6px 43.2px rgba(0,0,0,.4),0 17.6px 13.6px rgba(0,0,0,.2);
  animation:${ID}In .15s ease-out;scrollbar-width:thin;scrollbar-color:rgba(255,255,255,.2) transparent}
@keyframes ${ID}In{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
#${ID}-bubble *{box-sizing:border-box}
.da-title{font-weight:700}
.da-h{font-size:12px;font-weight:700;letter-spacing:1px;text-transform:uppercase;opacity:.45;margin-bottom:8px}
.da-row{display:flex;align-items:center;gap:12px}
.da-main{flex:1;min-width:0}
.da-name{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.da-sub{font-size:13px;opacity:.5;margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.da-btn{background:rgba(255,255,255,.92);color:#000;border:none;border-radius:20px;padding:8px 16px;font:inherit;font-size:14px;font-weight:700;cursor:pointer;white-space:nowrap}
.da-btn:hover{background:#fff}
.da-btn.ghost{background:rgba(255,255,255,.1);color:rgba(255,255,255,.9)}
.da-btn.ghost:hover{background:rgba(255,255,255,.18)}
.da-x{background:none;border:none;color:rgba(255,255,255,.4);font-size:18px;cursor:pointer;padding:2px 6px}
.da-x:hover{color:#fff}
.da-bar{height:4px;border-radius:2px;background:rgba(255,255,255,.12);overflow:hidden;margin-top:8px}
.da-bar i{display:block;height:100%;background:rgba(255,255,255,.85);transition:width .5s}
.da-ok{color:#4ade80}
.da-list{display:flex;flex-direction:column;gap:14px}
.da-alt{display:flex;flex-direction:column;gap:8px;margin-top:10px}
.da-foot{font-size:13px;opacity:.55;display:flex;flex-direction:column;gap:6px}
.da-foot a{color:inherit;text-decoration:underline;cursor:pointer}
.da-err{display:none;font-size:13px;color:#f87171}
#${ID}-btn svg{fill:currentColor}
.da-ep{position:absolute;right:10px;top:50%;transform:translateY(-50%);z-index:2;display:flex;align-items:center;gap:4px;
  height:32px;min-width:32px;padding:0 8px;border-radius:16px;background:rgba(0,0,0,.55);color:rgba(255,255,255,.85);cursor:pointer;
  opacity:0;transition:opacity .15s,background .15s}
.da-ep-host:hover > .da-ep,.da-ep.has{opacity:1}
.da-ep:hover{background:rgba(255,255,255,.9);color:#000}
.da-ep svg{width:16px;height:16px;fill:currentColor}
.da-ep b{font-size:12px;font-weight:700}
div:has(> [class*="addon-name-"]):has(> .sib-side, > .da-sbtn){display:flex;flex-direction:column;align-items:flex-start;gap:6px}
.da-sbtn{order:2;position:relative;z-index:3;display:inline-flex;align-items:center;justify-content:center;gap:4px;align-self:flex-start;vertical-align:middle;
  height:30px;min-width:30px;padding:0 8px;border-radius:15px;background:rgba(255,255,255,.08);color:rgba(255,255,255,.75);cursor:pointer;
  font-size:13px;font-weight:700;transition:background .15s,color .15s}
.da-sbtn.card{height:22px;min-width:22px;padding:0 7px;border-radius:6px}
/* In Stremio's own rows: a rectangle filling the left column under "Torrentio / 1080p". */
.da-sbtn.wide{align-self:stretch;height:30px;border-radius:8px;gap:6px;font-size:12px;font-weight:700;padding:0 8px}
.da-sbtn.wide b{font-size:12px}
/* Stremio Web 5.1's stream rows: a pill at the end of the name line, next to the play button. */
.da-pills{display:flex;gap:4px;margin-left:auto;flex:none}
.da-sbtn.head{height:26px;border-radius:13px;gap:4px;padding:0 8px;font-size:12px;flex:none}
.da-sbtn.head b{font-size:12px}
[class*="heading-"]:has(> .da-pills){flex-wrap:wrap;row-gap:4px}
[class*="heading-"]:has(> .da-pills) > [class*="name-"]{min-width:max-content}
.dp-move{display:flex;flex-direction:column;gap:3px;flex:none;min-width:30px}
.dp-mv{width:30px;height:22px;padding:0;font-size:10px;line-height:1;border-radius:6px}
.dp-mv:disabled{opacity:.25;cursor:default}
.ask-season{display:flex;flex-direction:column;gap:8px;margin:6px 0 2px}
.ask-sline{font-size:14px;line-height:1.4}
.ask-sline b{display:inline-block;min-width:22px;text-align:right;margin-right:6px}
.ask-sline span{display:block;margin-left:28px;font-size:12.5px;opacity:.55}
.da-sbtn:hover{background:rgba(255,255,255,.9);color:#000}
.da-sbtn svg{width:15px;height:15px;fill:currentColor}
.da-sbtn b{font-size:11px}
.da-sbtn.done{background:rgba(74,222,128,.16);color:#4ade80}
.da-sbtn.busy{background:color-mix(in srgb,var(--accent-color,var(--primary-accent-color)) 25%,transparent);color:color-mix(in srgb,var(--accent-color,var(--primary-accent-color)) 55%,white)}
#${ID}-page{position:fixed;inset:0;z-index:1002;background:var(--background-color-primary,var(--primary-background-color,#0c0b11));color:var(--foreground-color-primary,var(--primary-foreground-color,rgba(255,255,255,.9)));font-family:inherit;display:flex;flex-direction:column;animation:${ID}In .15s ease-out}
/* Opened from the sidebar: sit beside Stremio's own bars like its other pages (offsets set in openPage). */
/* Transparent, with the section's own content hidden (body.da-page-open), so whatever the theme
   paints behind Stremio's pages shows through, and nothing (like the Board's spotlight banner) is
   left showing through the transparent top bar. */
#${ID}-page.in-app{z-index:5;animation:none;background:transparent}
body.da-page-open [class*="main-nav-bars-container-"] > [class*="nav-content-container-"]{opacity:0 !important;pointer-events:none !important}
#${ID}-page.in-app .dp-back{display:none}
#${ID}-page *{box-sizing:border-box}
.dp-top{display:flex;align-items:center;gap:14px;padding:22px 40px 14px}
.dp-ver{font-size:12px;line-height:1.4;opacity:.6;white-space:nowrap}
.dp-ver:hover{opacity:1}
.dp-ver:empty{display:none}
.dp-back{background:rgba(255,255,255,.08);border:none;color:#fff;width:40px;height:40px;border-radius:20px;font-size:20px;cursor:pointer}
.dp-back:hover{background:rgba(255,255,255,.16)}
.dp-h1{font-size:26px;font-weight:700}
.dp-body{flex:1;overflow-y:auto;padding:6px 40px 48px;width:100%;scrollbar-width:thin;scrollbar-color:rgba(255,255,255,.2) transparent}
.dp-card{background:var(--surface-background-color,var(--overlay-color,rgba(255,255,255,.04)));border:1px solid rgba(255,255,255,.06);border-radius:var(--border-radius,14px);padding:16px 18px;margin-bottom:12px}
.dp-folder{display:flex;align-items:center;gap:18px;flex-wrap:wrap}
.dp-fl{flex:1;min-width:240px}
.dp-lbl{font-size:12px;font-weight:700;letter-spacing:1px;text-transform:uppercase;opacity:.45}
.dp-path{font-size:16px;font-weight:600;margin:4px 0;word-break:break-all}
.dp-actions{display:flex;gap:8px;flex-wrap:wrap}
.dp-meta{font-size:13px;opacity:.55}
.dp-sec{font-size:13px;font-weight:700;letter-spacing:1px;text-transform:uppercase;opacity:.5;margin:26px 2px 10px}
.dp-main{flex:1;min-width:0}
.dp-rel{font-size:13px;opacity:.5;margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dp-poster{width:44px;height:64px;border-radius:6px;background:rgba(255,255,255,.06) center/cover no-repeat;flex-shrink:0}
.dp-poster.big{width:58px;height:86px}
.dp-show-h{display:flex;align-items:center;gap:16px;margin-bottom:6px}
.dp-show-name{font-size:18px;font-weight:700}
.dp-link{cursor:pointer}
.dp-link:hover{text-decoration:underline;text-underline-offset:3px}
.dp-poster[data-act]{cursor:pointer;transition:box-shadow .1s ease-out}
.dp-poster[data-act]:hover{box-shadow:0 0 0 .15rem var(--foreground-color-primary,var(--primary-foreground-color,#fff))}
.dp-season{font-size:12px;font-weight:700;letter-spacing:1px;text-transform:uppercase;opacity:.45;margin:14px 0 4px}
.dp-ep{display:flex;align-items:center;gap:10px;padding:10px 0;border-top:1px solid rgba(255,255,255,.05)}
.dp-ep-t{font-weight:600}
.dp-sm{padding:8px 10px}
.dp-empty{text-align:center;padding:40px 18px;font-size:16px;line-height:1.7}
.dp-toggle-row{flex-basis:100%;display:flex;align-items:center;gap:14px;padding-top:14px;margin-top:2px;border-top:1px solid rgba(255,255,255,.06);cursor:pointer;user-select:none}
.dp-switch{width:44px;height:24px;border-radius:12px;background:rgba(255,255,255,.18);position:relative;flex-shrink:0;transition:background .15s}
.dp-switch i{position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:50%;background:#fff;transition:left .15s}
.dp-switch.on{background:var(--accent-color,var(--primary-accent-color))}
.dp-switch.on i{left:23px}
.dp-pin{width:34px;height:34px;padding:0;flex:none;display:inline-flex;align-items:center;justify-content:center;border-radius:8px;font-size:15px}
.dp-check{margin-top:4px;opacity:.75}
.dp-check.fixed{color:#4ade80;opacity:1}
.dp-keep.on{background:color-mix(in srgb,var(--accent-color,var(--primary-accent-color)) 25%,transparent);color:color-mix(in srgb,var(--accent-color,var(--primary-accent-color)) 55%,white)}
.dp-tag{display:inline-block;margin-left:8px;padding:1px 8px;border-radius:6px;font-size:11px;font-weight:700;background:rgba(74,222,128,.14);color:#4ade80;vertical-align:middle}
.dp-tag.ft-conv{background:rgba(251,191,36,.14);color:#fbbf24}
.dp-tag.ft-bad{background:rgba(248,113,113,.14);color:#f87171}
.dp-tag.ft-busy{background:rgba(255,255,255,.1);color:rgba(255,255,255,.75)}
/* Stremio sets overflow:hidden on everything, which would clip the menu to its button. */
.dp-menu-wrap,.dp-card.dp-show,.dp-ep,.dp-card.dp-folder,.dp-folder .dp-actions{overflow:visible}
.dp-menu-wrap{position:relative}
.dp-menu-wrap .da-btn.on{background:rgba(255,255,255,.2)}
.dp-menu{position:absolute;right:0;top:calc(100% + 6px);z-index:5;min-width:300px;width:max-content;display:flex;flex-direction:column;gap:2px;padding:6px;
  background:var(--modal-background-color,#1a1730);border:1px solid rgba(255,255,255,.12);border-radius:var(--border-radius,12px);box-shadow:0 12px 30px rgba(0,0,0,.5)}
.dp-menu.up{top:auto;bottom:calc(100% + 6px)}
.dp-opt{display:flex;align-items:center;gap:10px;background:none;border:none;color:rgba(255,255,255,.85);font:inherit;font-size:13px;text-align:left;padding:7px 10px;border-radius:8px;cursor:pointer;white-space:nowrap}
.dp-opt-sep{height:1px;background:rgba(255,255,255,.08);margin:4px 6px}
.dp-opt:hover{background:rgba(255,255,255,.08)}
.dp-opt.now{opacity:.6;cursor:default}
.dp-opt .dp-tag{margin:0;min-width:52px;text-align:center}
/* The file type guide is the last row of the folder card, under Auto-convert. */
.dp-folder .dp-help{flex-basis:100%;margin:0;padding-top:14px;margin-top:2px;border-top:1px solid rgba(255,255,255,.06)}
.dp-tablink{color:#b9a9ff}
/* The page's two tabs, next to its title. */
.dp-tabs{display:flex;gap:4px;margin-left:18px;padding:4px;border-radius:24px;background:rgba(255,255,255,.06)}
.dp-tab{display:inline-flex;align-items:center;gap:8px;border:none;background:none;color:rgba(255,255,255,.65);font:inherit;font-size:14px;font-weight:700;padding:8px 16px;border-radius:20px;cursor:pointer}
.dp-tab:hover{color:#fff;background:rgba(255,255,255,.08)}
.dp-tab.on{background:rgba(255,255,255,.92);color:#000}
.dp-tabn{min-width:20px;padding:1px 7px;border-radius:10px;font-size:12px;background:var(--accent-color,var(--primary-accent-color,#7b5bf5));color:#fff;text-align:center}
.dp-help summary{cursor:pointer;font-size:14px;font-weight:600;opacity:.75;list-style:none;display:flex;align-items:center;gap:8px;user-select:none}
.dp-help summary::-webkit-details-marker{display:none}
.dp-help summary::before{content:"";border-left:6px solid currentColor;border-top:5px solid transparent;border-bottom:5px solid transparent;transition:transform .15s}
.dp-help[open] summary::before{transform:rotate(90deg)}
.dp-help summary:hover{opacity:1}
.dp-help-rows{display:grid;grid-template-columns:auto auto max-content 1fr;gap:8px 14px;align-items:center;margin-top:10px;font-size:13.5px}
.dp-help-rows b{font-weight:600;white-space:nowrap}
.dp-tg{border:none;font-family:inherit;cursor:pointer;transition:opacity .15s,filter .15s}
.dp-tg:hover{filter:brightness(1.3)}
.dp-tg.off{background:rgba(255,255,255,.06);color:rgba(255,255,255,.35);text-decoration:line-through}
.dp-pro{color:#86efac}
.dp-con{color:#fca5a5}
.dp-help-rows .dp-dim{opacity:.3}
.dp-help-tip{margin-top:12px;font-size:13px;opacity:.6}
.da-btn:disabled{opacity:.3;cursor:not-allowed}
.dp-help-group{grid-column:1/-1;font-size:12px;font-weight:700;letter-spacing:1px;text-transform:uppercase;opacity:.45;margin-top:10px}
.dp-help-rows .dp-tag{margin:0;min-width:52px;text-align:center}
.dp-help-rows span{opacity:.75}
.dp-help-note{margin-top:14px;font-size:13px;opacity:.55}
#${ID}-ask{position:fixed;inset:0;z-index:1003;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;
  font-family:inherit;color:rgba(255,255,255,.9)}
#${ID}-ask *{box-sizing:border-box}
.ask-box{width:min(460px,92vw)}
.ask-btns{display:flex;flex-direction:column;gap:10px;margin-top:6px}
.ask-main{display:flex;flex-direction:column;align-items:flex-start;gap:2px;padding:12px 18px;border-radius:12px;font-size:15px;text-align:left}
.ask-main span{font-size:12px;font-weight:500;opacity:.6}
#${ID}-picker{position:fixed;inset:0;z-index:1003;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;
  font-family:inherit;color:rgba(255,255,255,.9)}
#${ID}-picker *{box-sizing:border-box}
.fp-box{width:min(640px,92vw);max-height:80vh;display:flex;flex-direction:column;gap:12px;background:var(--modal-background-color,#0f0d20);border:1px solid rgba(255,255,255,.08);
  border-radius:14px;padding:22px;box-shadow:0 24px 60px rgba(0,0,0,.6)}
.fp-h{font-size:18px;font-weight:700}
.fp-path{display:flex;align-items:center;gap:10px;font-size:14px;word-break:break-all;min-height:36px}
.fp-free{margin-left:auto;opacity:.5;white-space:nowrap}
.fp-up{padding:6px 12px}
.fp-list{flex:1;min-height:200px;overflow-y:auto;border:1px solid rgba(255,255,255,.06);border-radius:10px;padding:6px;scrollbar-width:thin;scrollbar-color:rgba(255,255,255,.2) transparent}
.fp-dir{padding:9px 12px;border-radius:8px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fp-dir:hover{background:rgba(255,255,255,.08)}
.fp-empty{padding:20px;text-align:center;opacity:.5;font-size:14px}
.fp-new{gap:8px}
.fp-in{flex:1;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);border-radius:20px;padding:8px 14px;color:#fff;font:inherit;font-size:14px;outline:none}
.fp-err{color:#f87171;font-size:13px;min-height:16px}
.fp-btns{display:flex;gap:8px;align-items:center}
.da-btn:disabled{opacity:.35;cursor:default}
.da-x.sure{color:#f87171;font-size:13px;font-weight:700}
#${ID}-pick{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:8px 12px 10px 6px;padding:12px 14px;border-radius:12px;
  background:color-mix(in srgb,var(--accent-color,var(--primary-accent-color)) 18%,transparent);border:1px solid color-mix(in srgb,var(--accent-color,var(--primary-accent-color)) 45%,transparent);color:#fff;font-size:14px}
#${ID}-note{position:fixed;left:50%;bottom:40px;transform:translateX(-50%);z-index:1001;background:var(--modal-background-color,#000);color:var(--foreground-color-primary,rgba(255,255,255,.92));
  padding:12px 18px;border-radius:12px;font-family:inherit;font-size:14px;box-shadow:0 12px 30px rgba(0,0,0,.45);max-width:80vw}
.da-remote{display:none !important}
section[class*="group-"]:has(a.da-remote):not(:has(a:not(.da-remote))){display:none !important}
.dp-top .dp-selbtn.on{background:color-mix(in srgb,var(--accent-color,var(--primary-accent-color)) 30%,transparent)}
.dp-count{opacity:.6;margin-left:4px}
.dp-warn{color:#fbbf24}
.dp-status{margin-top:4px}
.dp-crumb{margin:22px 0 12px}
.dp-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:22px 18px;margin-bottom:6px}
.dp-tile{display:flex;flex-direction:column;gap:5px;min-width:0}
/* Stremio's own tiles: on hover a 0.2rem ring in the text colour, and the picture zooms to 105% inside its frame. */
.dp-tframe{width:100%;aspect-ratio:2/3;border-radius:var(--border-radius,12px);position:relative;overflow:hidden;cursor:pointer;
  background:var(--surface-background-color,rgba(255,255,255,.06));transition:box-shadow .1s ease-out}
.dp-timg{position:absolute;inset:0;width:auto;height:auto;border-radius:0;transition:transform .1s ease-out}
.dp-tile:hover .dp-tframe,.dp-tile.on .dp-tframe{box-shadow:0 0 0 .2rem var(--foreground-color-primary,var(--primary-foreground-color,#fff))}
.dp-tile:hover .dp-timg{transform:scale(1.05)}
.dp-tbadge{position:absolute;right:8px;top:8px;min-width:24px;text-align:center;padding:2px 8px;border-radius:8px;background:rgba(0,0,0,.72);font-size:12.5px;font-weight:700}
.dp-tplay{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:56px;height:56px;border-radius:50%;border:none;background:rgba(255,255,255,.92);color:#000;font-size:20px;padding-left:4px;cursor:pointer;opacity:0;transition:opacity .15s}
.dp-tile:hover .dp-tplay{opacity:1}
.dp-tname{font-weight:600;font-size:14.5px;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;cursor:pointer}
.dp-tname:hover{text-decoration:underline;text-underline-offset:3px}
.dp-tmeta{font-size:12.5px;opacity:.55}
.dp-ttags{display:flex;flex-wrap:wrap;gap:4px}
.dp-ttags .dp-tag{margin:0}
.dp-sel{width:24px;height:24px;flex:none;border-radius:7px;border:2px solid rgba(255,255,255,.6);background:rgba(0,0,0,.4);cursor:pointer;padding:0;position:relative}
.dp-sel:hover{border-color:#fff}
.dp-sel.on,.dp-sel.part{background:var(--accent-color,var(--primary-accent-color,#7b5bf5));border-color:var(--accent-color,var(--primary-accent-color,#7b5bf5))}
.dp-sel.on::after{content:"";position:absolute;left:6px;top:2px;width:6px;height:11px;border:solid #fff;border-width:0 3px 3px 0;transform:rotate(45deg)}
.dp-sel.part::after{content:"";position:absolute;left:4px;right:4px;top:8.5px;height:3px;background:#fff;border-radius:2px}
.dp-tframe .dp-sel{position:absolute;left:8px;top:8px;z-index:2}
.dp-ep.on{background:color-mix(in srgb,var(--accent-color,var(--primary-accent-color,#7b5bf5)) 12%,transparent)}
.dp-season{display:flex;align-items:center;gap:10px}
/* The Strem+ desktop shortcut window: switch rows, section banners, status chips, the Create button. */
.dp-vt{font-size:17px;font-weight:700}
.dp-vchip{display:inline-flex;align-items:center;gap:7px;padding:4px 11px;border-radius:999px;background:rgba(255,255,255,.07);font-size:12.5px;font-weight:700;color:rgba(255,255,255,.7)}
.dp-vchip i{width:8px;height:8px;border-radius:50%;background:rgba(255,255,255,.35)}
.dp-vchip.ok{color:#bbf7d0}.dp-vchip.ok i{background:#4ade80;box-shadow:0 0 8px #4ade80}
.dp-vchip.busy{color:#ddd3ff}.dp-vchip.busy i{background:#a78bfa;animation:${ID}Pulse 1s ease-in-out infinite}
@keyframes ${ID}Pulse{50%{opacity:.25;transform:scale(.7)}}
.dp-in{width:100%;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);border-radius:10px;padding:9px 12px;color:#fff;font:inherit;font-size:14px;outline:none}
.dp-in:focus{border-color:var(--accent-color,var(--primary-accent-color,#7b5bf5))}
.dp-vhow{margin-top:6px}
.dp-vlist{display:flex;flex-direction:column;margin-top:14px;border-top:1px solid rgba(255,255,255,.06)}
.dp-vrow{display:flex;align-items:center;gap:14px;padding:11px 0;border-bottom:1px solid rgba(255,255,255,.04);cursor:pointer}
.dp-vrow > span:last-child{display:flex;flex-direction:column;gap:2px}
.dp-vrow input{display:none}
.dp-vrow.off{opacity:.45;cursor:default}
.dp-vbtns{display:flex;align-items:center;gap:10px;margin-top:16px;flex-wrap:wrap}
.dp-vmake{padding:11px 20px;font-size:14.5px;background:linear-gradient(135deg,#8b6cff,#6045d8);color:#fff}
.dp-vmake:hover{filter:brightness(1.1);background:linear-gradient(135deg,#8b6cff,#6045d8)}
.dp-vmake-green,.dp-vmake-green:hover{background:linear-gradient(135deg,#4ade80,#16a34a);color:#05210f}
.dp-vbanner{margin:14px 0 2px;padding:7px 12px;border-radius:8px;background:color-mix(in srgb,var(--accent-color,var(--primary-accent-color,#7b5bf5)) 16%,transparent);
  font-size:11.5px;font-weight:700;letter-spacing:1.1px;text-transform:uppercase;color:color-mix(in srgb,var(--accent-color,var(--primary-accent-color,#7b5bf5)) 45%,white)}
.dp-vdone{margin-top:10px;color:#4ade80;opacity:1}
.dp-top{overflow:visible;position:relative;z-index:6}
.dp-btnpill,.dp-btnpill:hover{display:inline-flex;align-items:center;gap:7px;background:linear-gradient(135deg,#4ade80,#16a34a);color:#05210f;box-shadow:0 0 14px rgba(74,222,128,.35)}
.dp-btnpill:hover{filter:brightness(1.1)}
#${ID}-sc{position:fixed;inset:0;z-index:1003;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;font-family:inherit;color:rgba(255,255,255,.9);outline:none}
#${ID}-sc *{box-sizing:border-box}
.dp-scbox{width:min(620px,92vw);max-height:86vh;display:flex;flex-direction:column;background:var(--modal-background-color,#0f0d20);border:1px solid rgba(255,255,255,.1);
  border-radius:16px;box-shadow:0 24px 60px rgba(0,0,0,.6);overflow:hidden}
.dp-schead{flex-shrink:0;display:flex;align-items:flex-start;gap:14px;padding:20px 22px 12px}
.dp-schead > div{flex:1}
.dp-scbody{overflow-y:auto;min-height:0;padding:0 22px 8px;margin-top:0;border-top:none;scrollbar-width:thin;flex:1 1 auto}
.dp-scbody > *,.dp-scvpn > *{flex-shrink:0}
.dp-scbody .dp-vbanner{display:flex;align-items:center;gap:10px}
.dp-scbody .dp-vbanner .dp-vchip{text-transform:none;letter-spacing:0;font-size:11.5px;padding:2px 9px}
.dp-scvpn{margin:2px 0 6px 58px;border-left:2px solid rgba(255,255,255,.08);padding-left:12px}
.dp-scvpn > summary{cursor:pointer;padding:8px 0;font-weight:700;font-size:14px;color:rgba(255,255,255,.8)}
.dp-scfoot{display:flex;align-items:center;gap:14px;padding:14px 22px 18px;border-top:1px solid rgba(255,255,255,.08)}
.dp-scfoot > .dp-meta{flex:1}
.dp-vadv{margin-top:12px}
.dp-vadv summary{cursor:pointer;font-size:13px;opacity:.6}
.dp-vadv .dp-vfield{margin-top:8px}
/* The queue: a card per show with its episodes inside, a clear gap between shows. */
.dp-qgroup{margin-bottom:18px;padding:14px 18px 6px}
.dp-qgroup.on{box-shadow:0 0 0 2px color-mix(in srgb,var(--accent-color,var(--primary-accent-color,#7b5bf5)) 60%,transparent)}
.dp-qhead{display:flex;align-items:center;gap:14px;padding-bottom:10px}
.dp-qhead .dp-show-name{font-size:17px}
.dp-qhead .da-bar{max-width:420px}
.dp-qrow{padding-left:4px}
.dp-qsum{margin-left:14px;font-weight:600;letter-spacing:0;text-transform:none;opacity:.9}
/* Right under the top card, and it stays at the top while you scroll. */
.dp-selbar{position:sticky;top:0;z-index:6;display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 0 12px;padding:12px 16px;border-radius:14px;
  background:var(--modal-background-color,#1a1730);border:1px solid rgba(255,255,255,.12);box-shadow:0 8px 30px rgba(0,0,0,.45);overflow:visible}
.dp-selbar .grow{flex:1}
.dp-selbar .dp-del.sure{background:rgba(248,113,113,.2);color:#f87171}
.dp-selbar .dp-menu{right:0;left:auto}
.da-hud{display:inline-flex;align-items:center;gap:8px;height:56px;min-width:56px;padding:0 12px;margin-right:0;border-radius:12px;justify-content:center;cursor:pointer;color:var(--foreground-color-primary,rgba(255,255,255,.9));opacity:.6;transition:opacity .15s,background .15s;font-size:14px;font-weight:600}
.da-hud:hover{opacity:1;background:rgba(255,255,255,.08)}
.da-hud.busy{opacity:1;background:color-mix(in srgb,var(--accent-color,var(--primary-accent-color,#7b5bf5)) 22%,transparent)}
.da-hud svg{width:28px;height:28px;fill:currentColor;flex:none}
.da-hud:not(.busy){padding:0}
.da-hud:not(.busy):not(:hover) svg{opacity:.6}
.da-hud.busy svg{animation:${ID}Bob 1.6s ease-in-out infinite}
@keyframes ${ID}Bob{0%,100%{transform:translateY(-1px)}50%{transform:translateY(2px)}}
.da-hud-n{min-width:22px;height:22px;padding:0 6px;border-radius:11px;display:inline-flex;align-items:center;justify-content:center;font-size:13px;background:var(--accent-color,var(--primary-accent-color,#7b5bf5));color:#fff}
#${ID}-hudpop{position:fixed;z-index:1004;width:400px;max-width:calc(100vw - 16px);max-height:70vh;overflow-y:auto;display:flex;flex-direction:column;gap:10px;padding:16px 18px;border-radius:14px;
  background:var(--modal-background-color,#1a1730);border:1px solid rgba(255,255,255,.1);box-shadow:0 16px 40px rgba(0,0,0,.55);color:var(--foreground-color-primary,rgba(255,255,255,.9));font-family:inherit;font-size:14px;scrollbar-width:thin}
#${ID}-hudpop .hp-h{font-weight:700;font-size:15px}
#${ID}-hudpop .hp-s{font-size:12.5px;opacity:.65}
#${ID}-hudpop .hp-tor{opacity:.5}
#${ID}-hudpop .hp-row{padding-top:10px;border-top:1px solid rgba(255,255,255,.07)}
#${ID}-hudpop .hp-t{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#${ID}-hudpop .da-bar{margin:6px 0 4px}
#${ID}-hudpop .hp-open{align-self:flex-start;margin-top:4px}
#${ID}-toast{position:fixed;top:24px;right:24px;z-index:1000;background:var(--modal-background-color,#000);border-radius:12px;padding:14px 16px;display:flex;align-items:center;gap:12px;
  color:var(--foreground-color-primary,rgba(255,255,255,.9));font-family:inherit;font-size:14px;box-shadow:0 12px 30px rgba(0,0,0,.45)}
`;
    document.head.appendChild(s);
  }

  // File type tag + how Stremio will play it (the helper converts downloads so they play directly).
  // Every container the helper can convert to, best first: [type, full name, pro, con, menu hint].
  const CONTAINERS = [
    ["mp4", "MPEG-4", "Plays smoothly in Stremio and on every device", "Stereo sound only here, no fancy subtitles", "Smooth in Stremio"],
    ["m4v", "iTunes Video", "Same as MP4, great on Apple devices", "Same limits as MP4", "Smooth in Stremio (Apple's MP4)"],
    ["mov", "QuickTime Movie", "Plays smoothly in Stremio, great on Apple devices", "Less common on TVs and Android", "Smooth in Stremio (Apple)"],
    ["mkv", "Matroska", "Keeps surround sound, every language and all subtitles", "Can freeze for a few seconds in Stremio", "Keeps every track, may freeze"],
    ["webm", "WebM", "Small files, made for web browsers", "Slow to convert, can freeze in Stremio", "Re-encodes the picture (slow), may freeze"],
    ["ts", "MPEG Transport Stream", "Exact copy, the way TV is broadcast", "Bigger files, can freeze in Stremio", "TV broadcast format, may freeze"],
    ["m2ts", "Blu-ray Transport Stream", "Exact copy, Blu-ray style", "Huge files, can freeze in Stremio", "Blu-ray format, may freeze"],
    ["avi", "Audio Video Interleave", "Plays on very old players", "Noticeably worse picture, can freeze", "Old XviD video, lower quality"],
    ["wmv", "Windows Media Video", "Plays on old Windows PCs", "Noticeably worse picture, can freeze", "Old Windows Media, lower quality"],
    ["flv", "Flash Video", "Tiny files", "Worst picture of all, can freeze", "Old Flash video, lower quality"],
  ];
  const TYPE_NAMES = Object.fromEntries(CONTAINERS.map(([t]) => [t, t.toUpperCase()]));
  const PLAYBACK = {
    direct: "Plays directly: smooth playback",
    kept: "Kept as downloaded: goes through Stremio's converter (may freeze briefly)",
    optimizing: (it) => `Converting to ${TYPE_NAMES[it.converting] || "MP4"}...`,
    swapping: (it) => `Converted to ${TYPE_NAMES[it.converting] || "MP4"}; switches over once you stop playing it`,
    pending: (it) => `Waiting to be converted to ${TYPE_NAMES[it.target] || "MP4"}`,
    failed: "Couldn't convert it, so it goes through Stremio's converter (may freeze briefly)",
    converter: "Goes through Stremio's converter (may freeze briefly)",
    checking: "Checking the audio for damage...",
    repairing: "Fixing a damaged bit of audio (the picture isn't touched)...",
    repaired: "Audio fixed; switches over once you stop playing it",
  };
  const playbackText = (it) => { const p = PLAYBACK[it.playback] || PLAYBACK.converter; return typeof p === "function" ? p(it) : p; };
  // Colour by how well Stremio copes with the file type: green plays directly, yellow (MKV) goes
  // through its converter, red is older or bulkier than MKV.
  const typeClass = (t) => (/^(MP4|M4V|MOV)$/.test(t) ? "" : /^(MKV|WEBM)$/.test(t) ? "ft-conv" : "ft-bad");
  const isMp4 = (t) => /^(MP4|M4V)$/.test(t || "");
  // File types turned off in the guide: hidden from Convert, and their files can't be played until
  // the type is turned back on or the file is converted.
  const isOff = (t) => (state.dl?.disabledTypes || []).includes(String(t || "").toLowerCase());
  function fileTag(it) {
    if (!it.fileType) return "";
    const label = it.playback === "repairing" ? `${it.fileType} · fixing audio` : it.playback === "checking" ? `${it.fileType} · checking`
      : it.playback === "optimizing" ? `${it.fileType} → ${TYPE_NAMES[it.converting] || "MP4"}` : it.fileType;
    return `<span class="dp-tag ${typeClass(it.fileType)}" title="${esc(playbackText(it) + (it.optimizeError ? ": " + it.optimizeError : ""))}">${esc(label)}</span>`;
  }
  // Converted files just say what they were downloaded as.
  const playbackNote = (it) => (it.originalType && it.originalType !== it.fileType && !["optimizing", "swapping", "pending", "checking", "repairing", "repaired"].includes(it.playback)
    ? `Original: ${it.originalType}` : playbackText(it));

  // Convert to MP4 on:  "Keep original (MKV)" until it's converted ("Convert to MP4" if kept).
  // Convert to MP4 off: a "Convert" dropdown with the other file types.
  // Nothing at all for files downloaded as MP4.
  function formatBtn(it) {
    if (!state.dl?.canConvert) return "";
    const autoPending = state.dl?.convertToMp4 !== false && !it.format && it.target === "mp4" && !isMp4(it.originalType) &&
      (it.status !== "done" || ["pending", "optimizing", "swapping"].includes(it.playback));
    if (autoPending) {
      return `<button class="da-btn ghost dp-sm" data-act="format" data-key="${it.key}" data-format="original"
        title="Don't convert it: keep the ${esc(it.originalType)} as downloaded (keeps surround sound, other languages and built-in subtitles for players like VLC; in Stremio it may freeze briefly)">Keep original (${esc(it.originalType)})</button>`;
    }
    const open = state.menuKey === it.key;
    const busy = ["pending", "optimizing", "swapping"].includes(it.playback);
    const avail = state.dl?.targets || ["mp4", "mov", "mkv"];
    let lastCls = null;
    const rows = CONTAINERS.filter(([t]) => avail.includes(t) && !isOff(t) && TYPE_NAMES[t] !== it.fileType).map(([t, , , , hint]) => {
      const now = busy && it.target === t, cls = typeClass(TYPE_NAMES[t]);
      // Once converted, the original's extra tracks are gone, so MKV only changes the file type.
      if (t === "mkv" && it.originalType !== it.fileType) hint = "Same picture and sound, may freeze";
      const sep = lastCls !== null && cls !== lastCls ? `<div class="dp-opt-sep"></div>` : ""; lastCls = cls;
      return `${sep}<button class="dp-opt${now ? " now" : ""}" data-act="format" data-key="${it.key}" data-format="${t}"><span class="dp-tag ${cls}">${TYPE_NAMES[t]}</span><span>${now ? "Converting to this" : hint}</span></button>`;
    }).join("") + (busy ? `<button class="dp-opt" data-act="format" data-key="${it.key}" data-format="original"><span class="dp-tag ft-busy">${esc(it.fileType)}</span><span>Leave it as it is</span></button>` : "");
    return `<div class="dp-menu-wrap"><button class="da-btn ghost dp-sm${open ? " on" : ""}" data-act="menu" data-key="${it.key}" title="Convert this file to another type">Convert ▾</button>
      ${open ? `<div class="dp-menu">${rows}</div>` : ""}</div>`;
  }
  // How many downloads run at once (the helper's `parallel`; older helpers don't report it).
  function parallelBtn() {
    const n = state.dl?.parallel, max = state.dl?.maxParallel || 5;
    if (!n) return "";
    const open = state.menuKey === "parallel";
    const rows = Array.from({ length: max }, (_, i) => i + 1).map((k) => `<button class="dp-opt${k === n ? " now" : ""}" data-act="parallel" data-n="${k}">
      <span class="dp-tag ft-busy">${k}</span><span>${k === 1 ? "One at a time: each episode is ready as soon as possible" : `${k} at once: shares your connection between them`}</span></button>`).join("");
    return `<div class="dp-menu-wrap"><button class="da-btn ghost${open ? " on" : ""}" data-act="menu" data-key="parallel"
      title="How many downloads run at the same time">${n === 1 ? "1 at a time" : `${n} at once`} ▾</button>${open ? `<div class="dp-menu">${rows}</div>` : ""}</div>`;
  }
  function helpBox() {
    const group = (title, cls) => `<div class="dp-help-group">${title}</div>` + CONTAINERS.filter(([t]) => typeClass(TYPE_NAMES[t]) === cls)
      .map(([t, name, pro, con]) => { const off = isOff(t);
        return `<button class="dp-tag dp-tg ${cls}${off ? " off" : ""}" data-act="toggle-type" data-type="${t}" title="${off ? `${TYPE_NAMES[t]} is off: click to turn it back on` : `Click to turn ${TYPE_NAMES[t]} off (its files can't be played until you turn it back on or convert them)`}">${TYPE_NAMES[t]}</button>
          <b class="${off ? "dp-dim" : ""}">${name}</b><span class="dp-pro${off ? " dp-dim" : ""}">+ ${pro}</span><span class="dp-con${off ? " dp-dim" : ""}">− ${con}</span>`; }).join("");
    return `<details class="dp-help"${state.helpOpen ? " open" : ""}><summary>What do the file types and colours mean?</summary>
      <div class="dp-help-tip">Click a colour badge to turn that file type off or on. Files of a type that's off can't be played until you turn it back on or convert them.</div>
      <div class="dp-help-rows">
        ${group("Plays directly in Stremio: smoothest", "")}
        ${group("Goes through Stremio's converter: may freeze briefly", "ft-conv")}
        ${group("Older or worse than MKV", "ft-bad")}
      </div>
      <div class="dp-help-note">Stremio only plays stereo, so converting to MP4 loses nothing here. Keep the original only if you'll also watch it in VLC, Plex or Kodi with surround sound.</div></details>`;
  }


  // Watched on the TV or phone: the helper deletes it a day after it was last played (📌 keeps it).
  function deleteNote(it) {
    if (!it.deleteAt) return "";
    const h = Math.round((it.deleteAt - Date.now()) / 3600_000);
    return ` · deletes ${h < 1 ? "soon" : `in ${h} h`}`;
  }

  function statusLine(it) {
    const pct = it.size ? Math.floor((it.done / it.size) * 100) : 0;
    switch (it.status) {
      case "done": return `<span class="da-ok">Ready to watch</span> · ${bytes(it.size)}${it.fileType ? " · " + esc(it.fileType) : ""}`;
      case "downloading": return `Downloading ${pct}% · ${bytes(it.speed)}/s · ${bytes(it.done)} of ${bytes(it.size)}`;
      case "queued": return `Queued${it.done ? " · " + pct + "%" : ""}`;
      // Why it waits: Stremio closed, no VPN, or the download limit (the helper says which).
      case "waiting": return `${esc(it.error || "Paused until Stremio is open")}${it.done ? " · " + pct + "%" : ""}`;
      case "watched": return "Watched · deleting";
      case "error": return `Retrying soon: ${esc(it.error)}`;
      default: return esc(it.status);
    }
  }

  function render() {
    const b = document.getElementById(ID + "-bubble"); if (!b) return;
    const keepScroll = b.scrollTop;
    let h = `<div class="da-title">Download ahead</div>`;

    if (state.helperDown) {
      h += `<div class="da-sub" style="white-space:normal">The Strem+ helper isn't running. Open Stremio with the <b>Strem+</b> button, which starts it. No button? Run the Strem+ setup again: github.com/BigBoy203/Strem_plus</div>`;
      b.innerHTML = h; return;
    }

    // Next episode
    h += `<div><div class="da-h">Next episode</div>`;
    const n = state.next;
    if (!n && !state.nextErr) h += `<div class="da-sub">Looking it up…</div>`;
    else if (state.nextErr === "movie") h += `<div class="da-sub">This is a movie, so there's no next episode.</div>`;
    else if (state.nextErr) h += `<div class="da-sub">${esc(state.nextErr)}</div>`;
    else {
      const it = itemFor(n.video.id);
      const name = `${epLabel(n.video)}${n.video.name || n.video.title ? " · " + esc(n.video.name || n.video.title) : ""}`;
      const pct = it?.size ? (it.done / it.size) * 100 : 0;
      if (it) {
        h += `<div class="da-row"><div class="da-main"><div class="da-name">${name}</div><div class="da-sub">${statusLine(it)}</div>
          ${it.status !== "done" ? `<div class="da-bar"><i style="width:${pct.toFixed(1)}%"></i></div>` : ""}</div></div>`;
      } else if (n.pick) {
        const info = streamInfo(n.pick);
        h += `<div class="da-row"><div class="da-main"><div class="da-name">${name}</div>
          <div class="da-sub" title="${esc(info.release)}">Same release · ${esc(info.quality)}${info.size ? " · " + bytes(info.size) : ""}</div></div>
          <button class="da-btn" data-act="dl-next">Download</button></div>`;
      } else {
        h += `<div class="da-name">${name}</div><div class="da-sub" style="white-space:normal">The release you're watching isn't listed for this episode. Pick one:</div><div class="da-alt">` +
          n.streams.slice(0, 4).map((s, i) => { const info = streamInfo(s);
            return `<div class="da-row"><div class="da-main"><div class="da-sub" style="opacity:.85" title="${esc(info.release)}">${esc(info.quality)} · ${esc(info.release)}</div></div><button class="da-btn ghost" data-act="dl-alt" data-i="${i}">Download</button></div>`; }).join("") + `</div>`;
      }
    }
    h += `<div class="da-err"></div></div>`;

    // All downloads
    const items = state.dl?.items || [];
    if (items.length) {
      h += `<div><div class="da-h">Downloads</div><div class="da-list">` + items.map((it) => {
        const pct = it.size ? (it.done / it.size) * 100 : 0;
        return `<div class="da-row"><div class="da-main"><div class="da-name" title="${esc(it.release || it.filename)}">${esc(it.title)}</div><div class="da-sub">${statusLine(it)}</div>
          ${["downloading", "queued", "waiting", "error"].includes(it.status) ? `<div class="da-bar"><i style="width:${pct.toFixed(1)}%"></i></div>` : ""}</div>
          <button class="da-x" title="Delete this download" data-act="remove" data-key="${it.key}">✕</button></div>`;
      }).join("") + `</div></div>`;
    }

    // Folder + addon
    const installed = addonInstalled();
    h += `<div class="da-foot">
      <div><a data-act="page">Open Download Streams</a></div>
      <div>${state.dl?.folder ? `Saves to ${esc(state.dl.folder)} · <a data-act="folder">Change</a>` : `<a data-act="folder">Choose a download folder</a>`}</div>
      <div>${installed ? "Downloaded episodes show as “📁 Downloaded” in the stream list." : `<a data-act="addon">Add “📁 Downloaded” to the stream list</a> (one-time addon install)`}</div>
      <div>${state.dl?.autoDelete !== false ? `Files are deleted after you watch ${Math.round(WATCHED_AT * 100)}% of the episode (unless kept).` : "Delete after watching is off."} Downloads only run while Stremio is open.</div></div>`;

    b.innerHTML = h;
    b.scrollTop = keepScroll;
  }

  function addonInstalled() {
    try { return (JSON.parse(localStorage.getItem("profile")).addons || []).some((a) => a.transportUrl === ADDON_URL); } catch (_) { return false; }
  }

  let bubbleTimer = null;
  function open() {
    if (document.getElementById(ID + "-bubble")) return;
    injectCSS();
    const b = document.createElement("div");
    b.id = ID + "-bubble";
    for (const ev of ["click", "dblclick", "mousedown", "mouseup", "wheel", "pointerdown"]) b.addEventListener(ev, (e) => e.stopPropagation());
    b.addEventListener("click", async (e) => {
      const el = e.target.closest("[data-act]"); if (!el) return;
      const act = el.dataset.act;
      if (act === "dl-next") { el.textContent = "Starting…"; el.disabled = true; return startDownload(state.next.pick); }
      if (act === "dl-alt") { el.textContent = "Starting…"; el.disabled = true; return startDownload(state.next.streams[Number(el.dataset.i)]); }
      if (act === "remove") { await api("/dl/remove", { key: el.dataset.key }).catch(() => {}); await refreshDownloads(); return render(); }
      if (act === "folder") { close(); await chooseFolder(); return; }
      if (act === "page") { close(); return openPage("streams"); }
      if (act === "addon") { close(); location.hash = "#/addons?addon=" + encodeURIComponent(ADDON_URL); }
    });
    document.body.appendChild(b);
    state.open = true;
    render();
    refreshDownloads().then(render);
    if (!state.next || state.next.forVideo !== state.player?.videoId) findNext().then(() => { if (state.next) state.next.forVideo = state.player?.videoId; render(); });
    bubbleTimer = setInterval(() => refreshDownloads().then(render), 2000);
  }

  function close() {
    document.getElementById(ID + "-bubble")?.remove();
    clearInterval(bubbleTimer);
    state.open = false;
  }
  const toggle = () => (state.open ? close() : open());

  document.addEventListener("pointerdown", (e) => {
    if (state.open && !e.target.closest(`#${ID}-bubble, #${ID}-btn`)) close();
  }, true);

  // ------------------------------------------------------------------ "downloaded copy ready" toast
  function showToast() {
    if (document.getElementById(ID + "-toast")) return;
    injectCSS();
    const t = document.createElement("div");
    t.id = ID + "-toast";
    t.innerHTML = `<span>📁 You downloaded this episode</span><button class="da-btn" data-act="play">Play from disk</button><button class="da-x" data-act="dismiss" title="Keep streaming">✕</button>`;
    for (const ev of ["click", "mousedown", "pointerdown"]) t.addEventListener(ev, (e) => e.stopPropagation());
    t.addEventListener("click", async (e) => {
      const act = e.target.closest("[data-act]")?.dataset.act;
      if (act === "dismiss") { state.toastDismissed.add(state.player?.videoId); t.remove(); }
      if (act === "play") playDownloaded().catch(() => t.remove());
    });
    document.body.appendChild(t);
  }

  async function playDownloaded() {
    const p = state.player; if (!p) return;
    const r = await (await fetch(resource(ADDON_URL, "stream", p.type, p.videoId))).json();
    const s = r.streams?.[0]; if (!s) return;
    const enc = encodeURIComponent(await encodeStream(s));
    location.hash = ["#", "player", enc, encodeURIComponent(ADDON_URL), ...p.parts.slice(4)].join("/");
  }

  // ------------------------------------------------------------------ episode list: download buttons
  // Each episode row gets a download button. Pressing it opens that episode's normal stream list
  // in "download mode": the next stream picked (including via StreamQualityPicker's cards) is
  // downloaded instead of played.
  // Stremio Web 5.1 (Nov 2026) redesigned the details page; these match the old and the new markup.
  const ROW = '[class*="video-container-"], [class*="list-"] > [class*="row-"] > [class*="video-"]';
  const STREAMS = '[class*="streams-container-"], section[class*="streams-"]';
  const STREAM_LINK = '[class*="streams-container-"] a, section[class*="streams-"] a';
  const TITLE = '[class*="title-container-"], [class*="title-"]';
  const isEpisodeRow = (el) => !!el.querySelector(TITLE);

  // The episode id ("tt0773262:6:5") from the row's React props, when we can find it.
  function rowVideoId(row) {
    const fk = Object.keys(row).find((k) => k.startsWith("__reactFiber"));
    for (let f = fk && row[fk], n = 0; f && n < 8; f = f.return, n++) {
      const p = f.memoizedProps || {};
      for (const v of [p.id, p.video?.id, p.videoId]) if (typeof v === "string" && /:\d+:\d+$/.test(v)) return v;
    }
    return null;
  }

  function decorateRows() {
    document.querySelectorAll(ROW).forEach((row) => {
      if (!isEpisodeRow(row)) return;
      row.classList.add("da-ep-host");
      let btn = row.querySelector(":scope > .da-ep");
      if (!btn) {
        injectCSS();
        if (getComputedStyle(row).position === "static") row.style.position = "relative";
        btn = document.createElement("div");
        btn.className = "da-ep";
        btn.innerHTML = ICON;
        btn.addEventListener("pointerdown", (e) => e.stopPropagation(), true);
        btn.addEventListener("mousedown", (e) => e.stopPropagation(), true);
        btn.addEventListener("click", (e) => {
          e.preventDefault(); e.stopPropagation();
          const title = row.querySelector(TITLE)?.textContent.trim() || "this episode";
          const it = itemFor(rowVideoId(row));
          if (it && it.status !== "watched") { showNote(`Already downloaded or downloading: ${title}`); return; }
          state.pickMode = { title, at: Date.now() };
          row.click(); // Stremio opens this episode's stream list
        });
        row.appendChild(btn);
      }
      // Show progress / done on the button.
      const it = itemFor(rowVideoId(row));
      const pct = it?.size ? Math.floor((it.done / it.size) * 100) : 0;
      const label = !it ? "" : it.status === "done" ? "✓" : it.status === "watched" ? "" : pct + "%";
      const title = !it ? "Download this episode (pick a stream)" : it.status === "done" ? "Downloaded, ready to watch" : `Downloading ${pct}%`;
      if (btn.dataset.label !== label) { btn.dataset.label = label; btn.classList.toggle("has", !!label); btn.querySelector("b")?.remove(); if (label) btn.insertAdjacentHTML("beforeend", `<b>${label}</b>`); }
      btn.title = title;
    });
  }

  // Download mode banner on the stream list, and the click interception.
  function pickVideoId() {
    // #/detail/<type>/<metaId>/<videoId>. A movie opened from the Library has no <videoId> (its
    // stream list shows anyway), and a movie's video id is its meta id.
    const m = location.hash.match(/^#\/detail\/(series|movie)\/([^/?]+)(?:\/([^/?]+))?/);
    if (!m || (!m[3] && m[1] !== "movie")) return null;
    const metaId = decodeURIComponent(m[2]);
    return { type: m[1], metaId, videoId: m[3] ? decodeURIComponent(m[3]) : metaId };
  }

  function updatePickBanner() {
    const list = document.querySelector('[class*="streams-list-"]') || document.querySelector('section[class*="streams-"] [class*="groups-"]');
    let banner = document.getElementById(ID + "-pick");
    const active = state.pickMode && pickVideoId() && list;
    if (!active) { banner?.remove(); return; }
    if (!banner) {
      injectCSS();
      banner = document.createElement("div");
      banner.id = ID + "-pick";
      banner.innerHTML = `<span>⬇ Pick a stream to <b>download</b>: <span class="da-pick-t"></span></span><button class="da-btn ghost" data-act="cancel">Cancel</button>`;
      banner.querySelector("[data-act=cancel]").addEventListener("click", (e) => { e.stopPropagation(); state.pickMode = null; banner.remove(); });
      list.prepend(banner);
    }
    banner.querySelector(".da-pick-t").textContent = state.pickMode.title;
  }

  async function streamFromLink(a) {
    const href = a.getAttribute("href") || "";
    const parts = href.split("/");
    if (parts[1] !== "player") return null;
    try {
      const bin = Uint8Array.from(atob(decodeURIComponent(parts[2])), (c) => c.charCodeAt(0));
      return JSON.parse(await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream("deflate"))).text());
    } catch (_) { return null; }
  }

  // Show / episode names from Cinemeta, cached per title.
  const metaCache = new Map();
  async function metaInfo(type, metaId) {
    if (!metaCache.has(metaId)) {
      metaCache.set(metaId, fetch(`https://v3-cinemeta.strem.io/meta/${type}/${encodeURIComponent(metaId)}.json`)
        .then((r) => r.json()).then((j) => j.meta || {}).catch(() => ({})));
    }
    return metaCache.get(metaId);
  }

  // Queues one stream for download. Used by download mode and by the per-stream buttons.
  // What the helper needs to download one stream for one episode (or movie).
  function downloadBody(stream, ids, meta) {
    const info = streamInfo(stream);
    const video = (meta.videos || []).find((v) => v.id === ids.videoId);
    const show = meta.name || "";
    const title = ids.type === "movie" ? show || ids.metaId
      : [show, video ? `S${video.season}E${video.episode}` : "", video?.name || video?.title ? "· " + (video.name || video.title) : ""].filter(Boolean).join(" ");
    return {
      infoHash: stream.infoHash, fileIdx: stream.fileIdx, url: stream.url,
      videoId: ids.videoId, metaId: ids.metaId, type: ids.type,
      show: show || ids.metaId, title: title || ids.videoId,
      filename: stream.behaviorHints?.filename || "", release: info.release, quality: info.quality, size: info.size,
    };
  }

  async function queueDownload(stream, ids) {
    if (!ids || !stream || (!stream.infoHash && !stream.url)) { showNote("That stream can't be downloaded (it's not a torrent or a direct link)."); return; }
    try {
      await refreshDownloads();
      const existing = itemForStream(ids.videoId, stream);
      if (existing && existing.status !== "watched") { showNote(existing.status === "done" ? "Already downloaded." : "Already downloading."); return; }
      if (!state.dl?.folder && !(await chooseFolder())) return showNote("No folder chosen, so nothing was downloaded.");
      const meta = await metaInfo(ids.type, ids.metaId);
      const body = downloadBody(stream, ids, meta);
      const title = body.title;
      await api("/dl/add", body);
      showNote(`Downloading ${title || "it"}. Track it from the download button in the player or on the episode.`);
      await refreshDownloads();
      // Back to the episode list (same season) once a download is picked. Movies have no list.
      const season = ids.type === "series" ? ids.videoId.match(/:(\d+):\d+$/)?.[1] : null;
      if (season && pickVideoId()?.videoId === ids.videoId) {
        location.hash = `#/detail/series/${encodeURIComponent(ids.metaId)}?season=${season}`;
      }
    } catch (er) { showNote("Couldn't start the download: " + er.message); }
  }

  // Download mode: the next stream clicked is downloaded instead of played.
  document.addEventListener("click", async (e) => {
    if (!state.pickMode || e.target.closest?.(".da-sbtn")) return;
    const a = e.target.closest && e.target.closest(STREAM_LINK);
    if (!a) return;
    e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
    state.pickMode = null; updatePickBanner();
    queueDownload(await streamFromLink(a), pickVideoId());
  }, true);

  // ------------------------------------------------------------------ "play from disk or torrent?"
  // Clicking a downloaded episode (in the episode list) or one of its streams (in the stream list)
  // asks whether to play the downloaded copy or stream it. Other episodes behave as normal.
  const readyItem = (videoId) => (state.dl?.items || []).find((i) => i.videoId === videoId && i.status === "done" && !isOff(i.fileType));

  function askPlay(it, streamLabel) {
    injectCSS();
    return new Promise((resolve) => {
      document.getElementById(ID + "-ask")?.remove();
      const m = document.createElement("div");
      m.id = ID + "-ask";
      m.innerHTML = `<div class="fp-box ask-box">
        <div class="fp-h">You downloaded this episode</div>
        <div class="dp-meta" style="font-size:14px">${esc(it.title)}${it.watched ? " · watched" : ""}</div>
        <div class="ask-btns">
          <button class="da-btn ask-main" data-act="disk">▶ Play from disk<span>No buffering · ${bytes(it.size)}</span></button>
          <button class="da-btn ghost ask-main" data-act="stream">⇄ ${esc(streamLabel)}<span>Use the torrent instead</span></button>
        </div>
        <div class="fp-btns"><span style="flex:1"></span><button class="da-btn ghost" data-act="cancel">Cancel</button></div></div>`;
      for (const ev of ["click", "dblclick", "mousedown", "mouseup", "wheel", "pointerdown", "keydown"]) m.addEventListener(ev, (e) => e.stopPropagation());
      const done = (v) => { m.remove(); window.removeEventListener("keydown", onKey, true); resolve(v); };
      const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(null); } };
      window.addEventListener("keydown", onKey, true);
      m.addEventListener("click", (e) => {
        const act = e.target.closest("[data-act]")?.dataset.act;
        if (act === "disk" || act === "stream") done(act);
        else if (act === "cancel" || e.target === m) done(null);
      });
      document.body.appendChild(m);
    });
  }

  document.addEventListener("click", async (e) => {
    if (state.pickMode || !e.isTrusted && !e.target.closest?.(STREAM_LINK)) return;
    if (e.target.closest?.(".da-sbtn, .da-ep, #" + ID + "-ask")) return;

    // A stream in the stream list (also reached when StreamQualityPicker clicks the hidden link).
    const a = e.target.closest?.(STREAM_LINK);
    if (a) {
      const ids = pickVideoId();
      const it = ids && readyItem(ids.videoId);
      if (!it || state.streamChosenFor === ids.videoId) return;
      const href = a.getAttribute("href") || "";
      if (!href.startsWith("#/player/")) return;
      const s = await linkStream(a);
      if (String(s?.url || "").startsWith(HELPER)) return; // already the "📁 Downloaded" stream
      e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
      const choice = await askPlay(it, "Play this stream");
      if (choice === "disk") playItem(it);
      if (choice === "stream") location.hash = href;
      return;
    }

    // An episode in the episode list.
    const row = e.target.closest?.(ROW);
    if (row && isEpisodeRow(row)) {
      const vid = rowVideoId(row);
      const it = vid && readyItem(vid);
      if (!it) return;
      e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
      const choice = await askPlay(it, "Choose a stream");
      if (choice === "disk") playItem(it);
      // row.click() is a synthetic click, which this handler lets through for rows.
      if (choice === "stream") { state.streamChosenFor = vid; row.click(); }
    }
  }, true);

  // ------------------------------------------------------------------ stream list: download buttons
  // A download button on every stream: on StreamQualityPicker's cards when it's on, and on
  // Stremio's own stream rows otherwise. One click downloads that exact stream.
  const linkStreams = new Map(); // href -> decoded stream (or null)
  function linkStream(a) {
    const href = a.getAttribute("href") || "";
    if (!linkStreams.has(href)) linkStreams.set(href, streamFromLink(a));
    return linkStreams.get(href);
  }

  function itemForStream(videoId, s) {
    if (!s) return null;
    return (state.dl?.items || []).find((it) => it.videoId === videoId &&
      (s.infoHash ? it.infoHash === s.infoHash.toLowerCase() && it.fileIdx === s.fileIdx : it.url === s.url));
  }

  function setStreamBtn(btn, it) {
    const pct = it?.size ? Math.floor((it.done / it.size) * 100) : 0;
    const st = !it || it.status === "watched" ? "" : it.status === "done" ? "done" : "busy";
    if (btn.dataset.st !== st || (st === "busy" && btn.dataset.pct !== String(pct))) {
      btn.dataset.st = st; btn.dataset.pct = pct;
      btn.classList.toggle("done", st === "done"); btn.classList.toggle("busy", st === "busy");
      btn.innerHTML = btn.classList.contains("wide") || btn.classList.contains("head")
        ? (st === "done" ? "<b>✓ Downloaded</b>" : ICON + `<b>${st === "busy" ? pct + "%" : "Download"}</b>`)
        : st === "done" ? "✓" : ICON + (st === "busy" && btn.dataset.text ? `<b>${pct}%</b>` : "");
      btn.title = st === "done" ? "Downloaded, ready to watch" : st === "busy" ? `Downloading ${pct}%` : "Download this stream";
    }
  }

  function decorateStreams() {
    const ids = pickVideoId();
    const box = document.querySelector(STREAMS);
    if (!ids || !box) return;
    const links = [...box.querySelectorAll("a")];
    const playable = (a) => (a.getAttribute("href") || "").startsWith("#/player/");

    // The button sits right after the quality: under "Torrentio 1080p" in Stremio's rows, after the
    // quality pill on Stream Quality Picker cards. (It used to float on the right, over the text.)
    const attach = (host, a, withText) => {
      let btn = host.querySelector(".da-sbtn");
      if (!btn) {
        injectCSS();
        btn = document.createElement("div");
        const head = !withText && host.querySelector('[class*="heading-"]');
        btn.className = "da-sbtn" + (withText ? " card" : head ? " head" : " wide");
        if (withText) btn.dataset.text = "1"; // text badges only on SQP cards; Stremio's rows feed SQP's parser
        btn.innerHTML = ICON;
        for (const ev of ["pointerdown", "mousedown", "mouseup", "dblclick"]) btn.addEventListener(ev, (e) => e.stopPropagation());
        btn.addEventListener("click", async (e) => {
          e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
          queueDownload(await linkStream(a), pickVideoId());
        });
        if (withText) {
          const row = host.querySelector(".sqp-r2"), pill = row?.querySelector(".sqp-pill");
          if (pill) pill.after(btn); else if (row) row.prepend(btn); else host.appendChild(btn);
        } else if (head) {
          // Download and Season sit together on the right; they move to their own line if the name is long.
          const pills = document.createElement("div");
          pills.className = "da-pills";
          pills.appendChild(btn);
          head.appendChild(pills);
          if (ids.type === "series") {
            const sb = document.createElement("div");
            sb.className = "da-sbtn head season";
            sb.title = "Download every episode of this season (from this release where it has them)";
            sb.innerHTML = ICON + "<b>Season</b>";
            for (const ev of ["pointerdown", "mousedown", "mouseup", "dblclick"]) sb.addEventListener(ev, (e) => e.stopPropagation());
            sb.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); downloadSeason(a, sb); });
            pills.appendChild(sb);
          }
        } else {
          const info = host.querySelector('[class*="info-container-"]'), name = info?.querySelector('[class*="addon-name-"]');
          if (name) name.after(btn); else if (info) info.appendChild(btn); else host.appendChild(btn);
        }
      }
      linkStream(a).then((s) => setStreamBtn(btn, itemForStream(ids.videoId, s)));
    };

    links.forEach((a) => {
      if (!playable(a)) return;
      attach(a, a, false);
      // The TV add-on's "⬇ Download" / "⏳ Downloading" rows are for the TV and phone; this PC has its own buttons.
      linkStream(a).then((s) => { if (/\/(queue|clip)\/[^/]+\/?[^/]*\.mp4$|\/clip\/(queued|busy)\.mp4$/.test(s?.url || "")) a.classList.add("da-remote"); });
    });
    document.querySelectorAll("#sqp-root .sqp-c[data-sqp]").forEach((card) => {
      const a = links[Number(card.dataset.sqp)];
      if (a && playable(a)) attach(card, a, true);
    });
  }

  // ------------------------------------------------------------------ season download
  // "Season" on a stream: download every episode of that season. A season pack is one torrent with a
  // file per episode, so each episode's streams are fetched from the same addon (with your addon
  // settings, taken from the stream's link) and the one from the same torrent is used. Episodes the
  // pack doesn't have are filled in with the best other stream at the same quality (most seeders).
  // Episodes already downloaded or queued, and ones that haven't aired yet, are skipped.
  const seedsOf = (s) => Number(String(streamInfo(s).seeders || "0").replace(/,/g, "")) || 0;
  // Resolution as a number (2160 for 4K...), from the addon's name line first, then the release text.
  const resOf = (s) => {
    for (const t of [s.name || "", `${s.title || ""} ${s.description || ""}`]) {
      const m = t.match(/\b(4320p|8k|2160p|4k|uhd|1440p|1080p|720p|576p|480p|360p)\b/i);
      if (m) return { "8k": 4320, "4k": 2160, uhd: 2160 }[m[1].toLowerCase()] || parseInt(m[1], 10);
    }
    return 0;
  };
  // Torrentio marks dubbed/foreign releases with flags. Flags present but no 🇬🇧 = probably no English audio.
  const english = (s) => {
    const flags = `${s.title || ""} ${s.description || ""}`.match(/[\u{1F1E6}-\u{1F1FF}]{2}/gu) || [];
    return !flags.length || flags.includes("🇬🇧");
  };

  async function seasonPlan(a, picked) {
    const ids = pickVideoId();
    if (!ids || ids.type !== "series" || !picked) return null;
    const addon = decodeURIComponent((a.getAttribute("href") || "").split("/")[3] || "");
    if (!/^https?:/.test(addon)) return null;
    const season = Number(ids.videoId.split(":")[1]);
    const meta = await metaInfo("series", ids.metaId);
    const now = Date.now();
    const eps = (meta.videos || [])
      .filter((v) => v.season === season && v.episode != null && (!v.released || Date.parse(v.released) <= now))
      .sort((x, y) => x.episode - y.episode);
    await refreshDownloads();
    const hashOf = (st) => String(st?.infoHash || "").toLowerCase();
    const hash = hashOf(picked);
    const plan = [], missing = [];
    let next = 0;
    const worker = async () => {
      while (next < eps.length) {
        const v = eps[next++];
        const have = itemFor(v.id);
        if (have && have.status !== "watched") { plan.push({ video: v, kind: "have" }); continue; }
        if (v.id === ids.videoId) { plan.push({ video: v, kind: "pack", stream: picked }); continue; }
        let streams = [];
        try { streams = (await (await fetch(resource(addon, "stream", "series", v.id))).json()).streams || []; } catch (_) {}
        const same = hash && streams.find((st) => hashOf(st) === hash);
        if (same) plan.push({ video: v, kind: "pack", stream: same });
        else missing.push({ video: v, streams: streams.filter((st) => st.infoHash || /^https?:/.test(st.url || "")) });
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);

    // Fill-ins: English, same quality or the closest below it, then the release that covers the most
    // missing episodes (so they come from one pack, not a different torrent each), then seeders.
    const want = resOf(picked) || 1080;
    const covers = new Map();
    for (const m of missing) for (const h of new Set(m.streams.map(hashOf).filter(Boolean))) covers.set(h, (covers.get(h) || 0) + 1);
    const key = (st) => {
      const r = resOf(st);
      return [english(st) ? 1 : 0, r && r <= want ? 1 : 0, r <= want ? r : -r, covers.get(hashOf(st)) || 0, seedsOf(st)];
    };
    const better = (x, y) => { const kx = key(x), ky = key(y); for (let i = 0; i < kx.length; i++) if (kx[i] !== ky[i]) return ky[i] - kx[i]; return 0; };
    for (const m of missing) {
      const best = [...m.streams].sort(better)[0];
      plan.push(best ? { video: m.video, kind: "fill", stream: best } : { video: m.video, kind: "none" });
    }
    plan.sort((x, y) => x.video.episode - y.video.episode);
    return { ids, season, meta, plan };
  }

  function askSeason(p) {
    injectCSS();
    const ep = (x) => `E${x.video.episode}`;
    const by = (k) => p.plan.filter((x) => x.kind === k);
    const pack = by("pack"), fill = by("fill"), have = by("have"), none = by("none");
    const todo = pack.length + fill.length;
    const line = (n, text, list, tip) => n ? `<div class="ask-sline"${tip ? ` title="${esc(tip)}"` : ""}><b>${n}</b> ${text}${list ? `<span>${esc(list)}</span>` : ""}</div>` : "";
    return new Promise((resolve) => {
      document.getElementById(ID + "-ask")?.remove();
      const m = document.createElement("div");
      m.id = ID + "-ask";
      m.innerHTML = `<div class="fp-box ask-box">
        <div class="fp-h">Download season ${p.season}</div>
        <div class="dp-meta" style="font-size:14px">${esc(p.meta.name || p.ids.metaId)} · ${p.plan.length} episode${p.plan.length === 1 ? "" : "s"}</div>
        <div class="ask-season">
          ${line(pack.length, pack.length === 1 ? "episode from this release" : "episodes from this release", pack.map(ep).join(" "), streamInfo(pack[0]?.stream || {}).release)}
          ${line(fill.length, fill.length === 1 ? "filled in from another release" : "filled in from other releases", fill.map(ep).join(" "), fill.map((x) => `${ep(x)}: ${streamInfo(x.stream).release}`).join("\n"))}
          ${line(have.length, "already downloaded or queued, skipped", have.map(ep).join(" "))}
          ${line(none.length, "with no stream found, skipped", none.map(ep).join(" "))}
        </div>
        <div class="fp-btns"><span style="flex:1"></span><button class="da-btn ghost" data-act="cancel">Cancel</button>
          <button class="da-btn" data-act="go" ${todo ? "" : "disabled"}>⬇ Download ${todo} episode${todo === 1 ? "" : "s"}</button></div></div>`;
      for (const ev of ["click", "dblclick", "mousedown", "mouseup", "wheel", "pointerdown", "keydown"]) m.addEventListener(ev, (e) => e.stopPropagation());
      const done = (v) => { m.remove(); window.removeEventListener("keydown", onKey, true); resolve(v); };
      const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(false); } };
      window.addEventListener("keydown", onKey, true);
      m.addEventListener("click", (e) => {
        const act = e.target.closest("[data-act]")?.dataset.act;
        if (act === "go") done(true);
        else if (act === "cancel" || e.target === m) done(false);
      });
      document.body.appendChild(m);
    });
  }

  async function downloadSeason(a, btn) {
    if (btn.dataset.busy) return;
    btn.dataset.busy = "1";
    const label = btn.innerHTML;
    btn.innerHTML = "<b>Checking…</b>";
    try {
      const picked = await linkStream(a);
      const p = await seasonPlan(a, picked);
      if (!p) { showNote("Couldn't work out this season's episodes."); return; }
      if (!(await askSeason(p))) return;
      if (!state.dl?.folder && !(await chooseFolder())) { showNote("No folder chosen, so nothing was downloaded."); return; }
      let n = 0;
      for (const x of p.plan) {
        if (x.kind !== "pack" && x.kind !== "fill") continue;
        await api("/dl/add", downloadBody(x.stream, { ...p.ids, videoId: x.video.id }, p.meta));
        n++;
      }
      await refreshDownloads();
      showNote(`Queued ${n} episode${n === 1 ? "" : "s"} of season ${p.season}. Reorder them on the Download Streams page.`);
    } catch (er) {
      showNote("Couldn't queue the season: " + er.message);
    } finally {
      btn.innerHTML = label;
      delete btn.dataset.busy;
    }
  }

  // ------------------------------------------------------------------ in-app folder picker
  // A Windows folder dialog opens behind Stremio's fullscreen window, so pick the folder in-app.
  // Resolves with the chosen folder (already saved in the helper) or null if cancelled.
  let pickerPromise = null;
  function chooseFolder() {
    if (pickerPromise) return pickerPromise;
    pickerPromise = new Promise((resolve) => {
      injectCSS();
      const m = document.createElement("div");
      m.id = ID + "-picker";
      m.innerHTML = `<div class="fp-box">
        <div class="fp-h">Choose a download folder</div>
        <div class="fp-path"></div>
        <div class="fp-list"></div>
        <div class="fp-new" style="display:none"><input class="fp-in" placeholder="New folder name" maxlength="80"><button class="da-btn" data-act="mk">Create</button></div>
        <div class="fp-err"></div>
        <div class="fp-btns"><button class="da-btn ghost" data-act="newdir">New folder</button><span style="flex:1"></span>
          <button class="da-btn ghost" data-act="cancel">Cancel</button><button class="da-btn" data-act="use">Use this folder</button></div></div>`;
      for (const ev of ["click", "dblclick", "mousedown", "mouseup", "wheel", "pointerdown", "keydown", "keyup", "keypress"]) m.addEventListener(ev, (e) => e.stopPropagation());
      document.body.appendChild(m);
      let cur = "";
      const err = (t) => { m.querySelector(".fp-err").textContent = t || ""; };
      const done = (val) => { m.remove(); pickerPromise = null; resolve(val); };
      async function go(p) {
        err("");
        try {
          const r = await api("/dl/browse?path=" + encodeURIComponent(p || ""));
          cur = r.path;
          m.querySelector(".fp-path").innerHTML = cur
            ? `<button class="da-btn ghost fp-up" data-act="up" data-p="${esc(r.parent || "")}">↑ Up</button><span>${esc(cur)}</span>${r.free != null ? `<span class="fp-free">${bytes(r.free)} free</span>` : ""}`
            : `<span>This PC</span>`;
          m.querySelector(".fp-list").innerHTML = r.dirs.length
            ? r.dirs.map((d) => `<div class="fp-dir" data-p="${esc(d.path)}">📁 ${esc(d.name)}</div>`).join("")
            : `<div class="fp-empty">No folders here. You can use this one, or make a new folder.</div>`;
          m.querySelector("[data-act=use]").disabled = !cur;
          m.querySelector("[data-act=newdir]").disabled = !cur;
        } catch (e) { err(e.message); }
      }
      m.addEventListener("click", async (e) => {
        const dir = e.target.closest(".fp-dir"); if (dir) return go(dir.dataset.p);
        const act = e.target.closest("[data-act]")?.dataset.act;
        if (act === "up") return go(e.target.closest("[data-act]").dataset.p);
        if (act === "cancel" || e.target === m) return done(null);
        if (act === "newdir") { const n = m.querySelector(".fp-new"); n.style.display = "flex"; n.querySelector("input").focus(); return; }
        if (act === "mk") {
          const name = m.querySelector(".fp-in").value.trim(); if (!name) return;
          try { const r = await api("/dl/mkdir", { path: cur, name }); m.querySelector(".fp-new").style.display = "none"; m.querySelector(".fp-in").value = ""; go(r.path); }
          catch (er) { err(er.message); }
          return;
        }
        if (act === "use" && cur) {
          try { const r = await api("/dl/set-folder", { path: cur }); await refreshDownloads(); done(r.folder); }
          catch (er) { err(er.message); }
        }
      });
      m.querySelector(".fp-in").addEventListener("keydown", (e) => { if (e.key === "Enter") m.querySelector("[data-act=mk]").click(); if (e.key === "Escape") done(null); });
      go(state.dl?.folder || "");
    });
    return pickerPromise;
  }

  function showNote(msg) {
    injectCSS();
    document.getElementById(ID + "-note")?.remove();
    const t = document.createElement("div");
    t.id = ID + "-note"; t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 5000);
  }

  // ------------------------------------------------------------------ Downloads page
  // Opened from the "Downloads" entry added to Stremio's sidebar (or the player's download menu).
  // A full-screen overlay: folder, what's downloading, and what's ready grouped by show and season.
  const PAGE_ID = ID + "-page";
  let pageTimer = null;
  // The page (address without its "?...") Downloads was opened over; leaving it closes Downloads.
  const routeOf = (h) => h.split("?")[0];
  let pageRoute = null;
  let pressedAt = 0; // a mouse button is held down on the page (see renderPage)

  // Stremio keeps a separate sidebar in each section (Board, Discover, Library, ...), so add the
  // entry to every one of them.
  function ensureNavItem() {
    document.querySelectorAll('[class*="vertical-nav-bar-container-"]').forEach(addNavItem);
  }
  // Add it the moment Stremio draws a section's sidebar (observer callbacks run before the next
  // paint), so it never blinks out when you switch sections. The 1 s timer below stays as a backstop.
  new MutationObserver(() => ensureNavItem()).observe(document.documentElement, { childList: true, subtree: true });
  // One "Downloads" entry after Library. The page has two tabs: "Personal Downloads" (what's
  // downloaded: Shows and Movies) and "Download Streams" (the queue: what's downloading or waiting).
  const PAGES = {
    library: { title: "Personal Downloads", tip: "Your downloaded shows and movies" },
    streams: { title: "Download Streams", tip: "What's downloading and waiting to download" },
  };
  function addNavItem(bar) {
    const lib = bar.querySelector('a[href^="#/library"]');
    if (!lib || bar.querySelector(".da-nav")) return;
    const item = document.createElement("a");
    item.className = lib.className.replace(/\bselected\b/, "") + " da-nav";
    item.title = "Downloads";
    item.tabIndex = -1;
    const iconClass = lib.querySelector("svg")?.getAttribute("class") || "";
    const labelClass = lib.querySelector("div")?.className || "";
    // Outline icon in the same style as Stremio's other sidebar icons (stroke in currentColor).
    item.innerHTML = `<svg class="${iconClass}" viewBox="0 0 512 512"><path d="M256 72v264M160 244l96 96 96-96M96 432h320" style="fill:none;stroke:currentcolor;stroke-linecap:round;stroke-linejoin:round;stroke-width:32"/></svg>` +
      `<div class="${labelClass}">Downloads</div>`;
    // Opens on the tab you used last.
    item.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); openPage(state.pageKind || "library"); });
    lib.after(item);
  }
  // The two tabs at the top of the page (the queue's shows how many are in it).
  function pageTabs() {
    const n = (state.dl?.items || []).filter((i) => ACTIVE.includes(i.status)).length;
    return Object.entries(PAGES).map(([kind, p]) => `<button class="dp-tab${state.pageKind === kind ? " on" : ""}" data-act="tab" data-kind="${kind}" title="${p.tip}">${p.title}${kind === "streams" && n ? `<span class="dp-tabn">${n}</span>` : ""}</button>`).join("");
  }

  function openPage(kind = "library") {
    close();
    const open = document.getElementById(PAGE_ID);
    if (open) {
      // Already open: switch between the two tabs.
      if (state.pageKind !== kind) {
        state.pageKind = kind; state.menuKey = null; state.confirmKey = null;
        renderPage(); open.querySelector(".dp-body").scrollTop = 0;
      }
      return;
    }
    state.pageKind = kind;
    injectCSS();
    const pg = document.createElement("div");
    pg.id = PAGE_ID;
    pageRoute = routeOf(location.hash);
    pg.innerHTML = `<div class="dp-top"><button class="dp-back" data-act="close" title="Back">←</button><div><div class="dp-h1">Downloads</div><div class="dp-ver"></div></div><div class="dp-tabs"></div>
      <button class="da-btn dp-btnpill" data-act="shortcut" title="Make a desktop shortcut that opens Stremio with Strem+">⚡ Strem+ desktop shortcut</button>
      <span style="flex:1"></span>
      <button class="da-btn ghost dp-selbtn" data-act="selmode" title="Pick several downloads to move, convert or delete together">Select</button></div><div class="dp-body"></div>`;
    // From the sidebar, sit beside Stremio's bars like its own pages; from the player (no bars), full screen.
    if (visibleBars()) { pg.classList.add("in-app"); placePage(pg); markNav(true); document.body.classList.add("da-page-open"); }
    for (const ev of ["click", "dblclick", "mousedown", "mouseup", "wheel", "pointerdown", "keydown"]) pg.addEventListener(ev, (e) => e.stopPropagation());
    pg.addEventListener("pointerdown", () => { pressedAt = Date.now(); }, true);
    pg.addEventListener("pointerup", () => { pressedAt = 0; }, true); // before "click", which may redraw
    pg.addEventListener("click", onPageClick);
    document.body.appendChild(pg);
    renderPage();
    refreshDownloads().then(renderPage);
    pageTimer = setInterval(() => refreshDownloads().then(renderPage), 2000);
  }

  // Stremio's sidebar and top bar for the current page, if they're showing.
  function visibleBars() {
    const vis = (sel) => [...document.querySelectorAll(sel)].find((e) => e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0);
    const side = vis('nav[class*="vertical-nav-bar-container-"]'), top = vis('nav[class*="horizontal-nav-bar-container-"]');
    return side && top ? { side, top } : null;
  }
  function placePage(pg = document.getElementById(PAGE_ID)) {
    const b = pg?.classList.contains("in-app") && visibleBars();
    if (!b) return;
    pg.style.inset = `${Math.round(b.top.getBoundingClientRect().bottom)}px 0 0 ${Math.round(b.side.getBoundingClientRect().right)}px`;
  }
  // Highlight Downloads in the sidebar while the page is open, like Stremio does for its pages.
  let navWasSelected = null;
  function markNav(on) {
    if (on) {
      if (!navWasSelected) {
        navWasSelected = [...document.querySelectorAll('nav[class*="vertical-nav-bar-container-"] a.selected:not(.da-nav)')];
        navWasSelected.forEach((a) => a.classList.remove("selected"));
      }
      document.querySelectorAll(".da-nav").forEach((a) => a.classList.add("selected"));
    } else {
      document.querySelectorAll(".da-nav").forEach((a) => a.classList.remove("selected"));
      (navWasSelected || []).forEach((a) => a.classList.add("selected")); navWasSelected = null;
    }
  }
  // Leaving through the sidebar or top bar (or any navigation) closes the page.
  // Only a move to another page counts: Stremio adds things like "?sort=lastwatched" to the address
  // of the section you're on a moment after you open it, which mustn't close Downloads.
  window.addEventListener("hashchange", () => { if (document.getElementById(PAGE_ID) && routeOf(location.hash) !== pageRoute) closePage(); });
  document.addEventListener("click", (e) => {
    const a = e.target.closest?.('nav[class*="nav-bar-container-"] a, nav[class*="nav-bar-container-"] [class*="button-container"]');
    if (a && !a.classList.contains("da-nav") && document.getElementById(PAGE_ID)) closePage();
  }, true);
  window.addEventListener("resize", () => placePage());

  function closePage() {
    if (document.getElementById(PAGE_ID)?.classList.contains("in-app")) markNav(false);
    document.getElementById(PAGE_ID)?.remove();
    document.body.classList.remove("da-page-open");
    pageRoute = null;
    clearInterval(pageTimer);
  }

  async function onPageClick(e) {
    const el = e.target.closest("[data-act]");
    if (!el) { if (state.menuKey) { state.menuKey = null; renderPage(); } return; }
    const act = el.dataset.act, key = el.dataset.key;
    if (act === "shortcut") return openShortcut();
    if (act === "scclose") { state.scOpen = false; return renderShortcut(); }
    if (act === "menu") { state.menuKey = state.menuKey === key ? null : key; return renderPage(); }
    state.menuKey = null;
    // Selecting several (see selBar).
    if (act === "selmode") { state.sel = state.sel ? null : new Set(); state.confirmKey = null; return renderPage(); }
    if (act === "sel") {
      const keys = el.dataset.keys.split(",").filter(Boolean), all = keys.every((k) => state.sel?.has(k));
      keys.forEach((k) => (all ? state.sel.delete(k) : state.sel.add(k)));
      state.confirmKey = null; return renderPage();
    }
    if (act === "selall" || act === "selnone") {
      const mine = (state.dl?.items || []).filter((i) => (state.pageKind === "streams" ? ACTIVE.includes(i.status) : i.status === "done"));
      state.sel = new Set(act === "selall" ? mine.map((i) => i.key) : []);
      return renderPage();
    }
    if (act === "tab") { return openPage(el.dataset.kind); }
    if (act === "opengroup" && state.sel && el.dataset.type === "movie") {
      const keys = el.dataset.keys.split(","), all = keys.every((k) => state.sel.has(k));
      keys.forEach((k) => (all ? state.sel.delete(k) : state.sel.add(k)));
      return renderPage();
    }
    if (act === "opengroup") { state.openGroup = el.dataset.g; renderPage(); document.querySelector(`#${PAGE_ID} .dp-body`)?.scrollTo({ top: 0 }); return; }
    if (act === "closegroup") { state.openGroup = null; return renderPage(); }
    if (act === "selmove" && state.sel?.size) {
      const active = (state.dl?.items || []).filter((i) => ACTIVE.includes(i.status));
      return applyOrder(movedOrder(queueGroups(active), state.sel, el.dataset.to));
    }
    if (act === "gmove" || act === "emove") {
      const groups = queueGroups((state.dl?.items || []).filter((i) => ACTIVE.includes(i.status)));
      const swap = (arr, i, j) => { if (j >= 0 && j < arr.length) [arr[i], arr[j]] = [arr[j], arr[i]]; };
      const d = el.dataset.to === "up" ? -1 : 1;
      if (act === "gmove") { const i = groups.findIndex((g) => g.key === el.dataset.g); swap(groups, i, i + d); }
      else { const g = groups.find((x) => x.items.some((i) => i.key === key)); const i = g.items.findIndex((x) => x.key === key); swap(g.items, i, i + d); }
      return applyOrder(groups.flatMap((g) => g.items.map((i) => i.key)));
    }
    if (act === "vpn") {
      const what = el.dataset.do;
      el.disabled = true; el.textContent = what === "connect" ? "Connecting…" : what === "disconnect" ? "Disconnecting…" : what === "make-button" ? "Creating…" : "Opening…";
      try {
        const r = await api("/vpn/" + what, what === "make-button" ? { kind: el.dataset.kind || "vpn" } : {});
        if (what === "make-button") {
          const msg = `“${r.name}” is on your desktop and in the Start menu. Use it instead of Stremio's own shortcut. To put it on your taskbar: right-click Strem+ in the Start menu › Pin to taskbar.`;
          state.scMade = msg;
          showNote(msg);
        }
        else if (r && r.ok === false && r.error) showNote(r.error);
      } catch (er) { showNote(er.message); }
      await refreshDownloads(); return renderPage();
    }
    if (act === "resume") {
      await api("/dl/settings", { paused: false }).catch((er) => showNote(er.message));
    }
    if (act === "selrunning") {
      state.sel = new Set((state.dl?.items || []).filter((i) => i.status === "downloading").map((i) => i.key));
      return renderPage();
    }
    if (act === "selformat" && state.sel?.size) {
      for (const k of state.sel) await api("/dl/format", { key: k, format: el.dataset.format }).catch(() => {});
      showNote(el.dataset.format === "original" ? `Keeping ${state.sel.size} as downloaded.` : `Converting ${state.sel.size} to ${TYPE_NAMES[el.dataset.format] || el.dataset.format} (one at a time).`);
    }
    if (act === "seldel" && state.sel?.size) {
      if (state.confirmKey !== "__sel") {
        state.confirmKey = "__sel";
        clearTimeout(state.confirmTimer);
        state.confirmTimer = setTimeout(() => { state.confirmKey = null; renderPage(); }, 3000);
        return renderPage();
      }
      state.confirmKey = null;
      const n = state.sel.size;
      for (const k of state.sel) await api("/dl/remove", { key: k }).catch(() => {});
      state.sel = new Set();
      showNote(`Deleted ${n} download${n === 1 ? "" : "s"}.`);
    }
    if (act === "close") return closePage();
    if (act === "updcheck" || act === "updrun") {
      state.updAsked = true;
      if (state.upd) state.upd.busy = act === "updcheck" ? "checking" : "updating";
      renderPage();
      try { state.upd = await api(act === "updcheck" ? "/update/check" : "/update/run", {}); } catch (er) { if (state.upd) { state.upd.busy = ""; state.upd.error = er.message; } }
      return renderPage();
    }
    if (act === "folder") { await chooseFolder(); }
    if (act === "open") { await api("/dl/open-folder", key ? { key } : {}).catch((er) => showNote(er.message)); return; }
    if (act === "remove") {
      // Two clicks to delete: the first turns the ✕ into "Delete?" for a few seconds.
      if (state.confirmKey !== key) {
        state.confirmKey = key;
        el.classList.add("sure"); el.textContent = "Delete?";
        clearTimeout(state.confirmTimer);
        state.confirmTimer = setTimeout(() => { state.confirmKey = null; renderPage(); }, 3000);
        return;
      }
      state.confirmKey = null;
      await api("/dl/remove", { key }).catch(() => {});
    }
    if (act === "keep") {
      const it = (state.dl?.items || []).find((i) => i.key === key);
      await api("/dl/keep", { key, keep: !it?.keep }).catch((er) => showNote(er.message));
    }
    if (act === "move") {
      await api("/dl/move", { key, to: el.dataset.to }).catch((er) => showNote(er.message));
    }
    if (act === "check") {
      await api("/dl/check", {}).catch((er) => showNote(er.message));
    }
    if (act === "format") {
      await api("/dl/format", { key, format: el.dataset.format }).catch((er) => showNote(er.message));
    }
    if (act === "goto") {
      const { type, gmeta, vid } = el.dataset;
      if (!gmeta) return;
      closePage();
      location.hash = `#/detail/${type}/${encodeURIComponent(gmeta)}${vid ? "/" + encodeURIComponent(vid) : ""}`;
      return;
    }
    if (act === "toggle-type") {
      const off = new Set(state.dl?.disabledTypes || []);
      off.has(el.dataset.type) ? off.delete(el.dataset.type) : off.add(el.dataset.type);
      await api("/dl/settings", { disabledTypes: [...off] }).catch((er) => showNote(er.message));
    }
    if (act === "convert") {
      await api("/dl/settings", { convertToMp4: state.dl?.convertToMp4 === false }).catch((er) => showNote(er.message));
    }
    if (act === "parallel") {
      await api("/dl/settings", { parallel: Number(el.dataset.n) }).catch((er) => showNote(er.message));
    }
    if (act === "reqvpn") return vpnSave({ requireVpn: state.dl?.requireVpn === false });
    if (act === "autodel") {
      await api("/dl/settings", { autoDelete: state.dl?.autoDelete === false }).catch((er) => showNote(er.message));
    }
    if (act === "play") { const it = (state.dl?.items || []).find((i) => i.key === key); if (it) { closePage(); playItem(it); } return; }
    await refreshDownloads(); renderPage();
  }

  async function playItem(it) {
    const r = await (await fetch(resource(ADDON_URL, "stream", it.type, it.videoId))).json();
    const s = r.streams?.find((x) => x.url.includes("/dl/file/" + it.key)) || r.streams?.[0];
    if (!s) return showNote("That file isn't available any more.");
    location.hash = ["#", "player", encodeURIComponent(await encodeStream(s)), encodeURIComponent(ADDON_URL),
      encodeURIComponent("https://v3-cinemeta.strem.io/manifest.json"), it.type, encodeURIComponent(it.metaId || it.videoId.split(":")[0]),
      encodeURIComponent(it.videoId)].join("/");
  }

  // Clickable covers and names: the show/movie page, or for an episode name that season and episode.
  function gotoAttrs(type, metaId, videoId) {
    const ep = type === "series" && videoId && videoId !== metaId ? videoId : "";
    return `data-act="goto" data-type="${type}" data-gmeta="${esc(metaId)}" data-vid="${esc(ep)}" title="${ep ? "Go to this episode" : `Go to this ${type === "movie" ? "movie" : "show"}`}"`;
  }
  // Result of the last "Check files" (shown for 10 minutes).
  function checkSummary() {
    const c = state.dl?.check, left = state.dl?.checkPending || 0;
    if (state.dl?.detecting) return `<div class="dp-meta dp-check">Looking for downloads in the folder...</div>`;
    if (!c || Date.now() - c.at > 10 * 60_000) return "";
    const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
    // Downloads found in the folder that weren't on the list (and files that couldn't be matched to a show or movie).
    const added = c.added ? `Found ${plural(c.added, "download")} that weren't listed. ` : "";
    const lost = c.unmatched?.length ? ` Couldn't tell what ${plural(c.unmatched.length, "file")} ${c.unmatched.length === 1 ? "is" : "are"}: ${c.unmatched.slice(0, 3).join(", ")}${c.unmatched.length > 3 ? "..." : ""}` : "";
    const msg = left ? `${added}Checking files: ${c.total - left} of ${c.total} done${c.fixed ? ` · fixed ${c.fixed}` : ""}`
      : c.found ? `${added}Check done: fixed ${c.fixed} of ${c.found} file${c.found > 1 ? "s" : ""} with damaged audio`
      : `${added}Check done: ${c.total ? `all ${plural(c.total, "file")} ${c.total === 1 ? "is" : "are"} fine` : "nothing to check"}`;
    return `<div class="dp-meta dp-check${(!left && c.found) || c.added ? " fixed" : ""}">${esc(msg + lost)}</div>`;
  }
  const eta = (it) => (it.speed > 0 && it.size ? Math.max(0, (it.size - it.done) / it.speed) : null);
  const fmtDur = (s) => { if (s == null) return ""; s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return h ? `${h}h ${m}m left` : m ? `${m}m left` : `${s}s left`; };
  const epOf = (it) => { const m = it.videoId.match(/:(\d+):(\d+)$/); return m ? { s: Number(m[1]), e: Number(m[2]) } : null; };

  // Selecting several downloads (the Select button at the top): checkboxes on the queue, the
  // show/movie cards, seasons and episodes, and a bar under the top card to move, convert or delete
  // them all. Each tab keeps its own picks, and they stay while you open one show, go back, open
  // another (or even close and reopen the page), so episodes from several shows can be picked at once.
  // state.sel is the current tab's Set of keys while selecting, null otherwise.
  state.sels = { library: new Set(), streams: new Set() };
  Object.defineProperty(state, "sel", {
    get() { return this.selMode ? this.sels[this.pageKind || "library"] : null; },
    set(v) {
      if (!v) { this.selMode = false; this.sels.library.clear(); this.sels.streams.clear(); return; }
      this.selMode = true; this.sels[this.pageKind || "library"] = v;
    },
  });
  const selBox = (keys) => {
    if (!state.sel || !keys.length) return "";
    const n = keys.filter((k) => state.sel.has(k)).length;
    return `<button class="dp-sel${n === keys.length ? " on" : n ? " part" : ""}" data-act="sel" data-keys="${keys.join(",")}" title="${n === keys.length ? "Unselect" : "Select"}"></button>`;
  };
  function selBar(items) {
    const n = state.sel.size;
    const chosen = items.filter((i) => state.sel.has(i.key));
    const streams = state.pageKind === "streams";
    const groups = new Set(chosen.map((i) => i.metaId || i.videoId.split(":")[0])).size;
    const mv = (to, label, tip) => `<button class="da-btn ghost dp-sm" data-act="selmove" data-to="${to}" ${n ? "" : "disabled"} title="${tip}">${label}</button>`;
    const open = state.menuKey === "selconv";
    const avail = state.dl?.targets || [];
    let lastCls = null;
    const rows = CONTAINERS.filter(([t]) => avail.includes(t) && !isOff(t)).map(([t, , , , hint]) => {
      const cls = typeClass(TYPE_NAMES[t]);
      const sep = lastCls !== null && cls !== lastCls ? `<div class="dp-opt-sep"></div>` : ""; lastCls = cls;
      return `${sep}<button class="dp-opt" data-act="selformat" data-format="${t}"><span class="dp-tag ${cls}">${TYPE_NAMES[t]}</span><span>${hint}</span></button>`;
    }).join("") + `<div class="dp-opt-sep"></div><button class="dp-opt" data-act="selformat" data-format="original"><span class="dp-tag ft-busy">As is</span><span>Keep as downloaded (don't convert)</span></button>`;
    const sure = state.confirmKey === "__sel";
    return `<div class="dp-selbar"><b>${n ? `${n} selected${!streams && groups > 1 ? ` from ${groups} titles` : ""}` : streams ? "Pick downloads" : "Pick episodes or movies"}</b>
      <button class="da-btn ghost dp-sm" data-act="selall">Select all</button>${streams ? `<button class="da-btn ghost dp-sm" data-act="selrunning" title="Select the downloads that are running right now">Select downloading</button>` : ""}${n ? `<button class="da-btn ghost dp-sm" data-act="selnone">Clear</button>` : ""}
      <span class="grow"></span>
      ${streams ? mv("top", "⤒ Top", "Move to the top of the queue") + mv("up", "▲ Up", "Move up one place") + mv("down", "▼ Down", "Move down one place") + mv("bottom", "⤓ Bottom", "Move to the bottom of the queue") : ""}
      ${state.dl?.canConvert ? `<div class="dp-menu-wrap"><button class="da-btn ghost dp-sm${open ? " on" : ""}" data-act="menu" data-key="selconv" ${n ? "" : "disabled"} title="Convert every selected download (ones still downloading are converted when they finish)">Convert ▾</button>${open && n ? `<div class="dp-menu">${rows}</div>` : ""}</div>` : ""}
      <button class="da-btn ghost dp-sm dp-del${sure ? " sure" : ""}" data-act="seldel" ${n ? "" : "disabled"} title="Delete the selected downloads and their files">${sure ? `Delete ${n}?` : "✕ Delete"}</button>
      <button class="da-btn dp-sm" data-act="selmode">Done</button></div>`;
  }
  // Shows and movies that are ready, grouped like the Library: show -> its episodes, movie -> its file(s).
  function readyGroups(ready) {
    const shows = new Map(), movies = new Map();
    for (const it of ready) {
      const k = it.metaId || it.videoId.split(":")[0] || it.title;
      const to = it.type === "movie" ? movies : shows;
      if (!to.has(k)) to.set(k, { key: k, name: it.type === "movie" ? it.title : it.title.split(/ S\d+E\d+/)[0], metaId: it.metaId, type: it.type, items: [] });
      to.get(k).items.push(it);
    }
    const newest = (g) => Math.max(...g.items.map((i) => i.finishedAt || i.addedAt || 0));
    const sort = (m) => [...m.values()].sort((a, b) => newest(b) - newest(a));
    return { shows: sort(shows), movies: sort(movies) };
  }
  const remoteTag = (it) => (it.remote ? `<span class="dp-tag ft-busy" title="Started from your ${esc(it.from || "TV")} with the TV add-on">📺 From ${esc(it.from || "TV")}</span>` : "");
  function tile(g) {
    const size = g.items.reduce((a, i) => a + (i.size || 0), 0);
    const keys = g.items.map((i) => i.key);
    const one = g.type === "movie" && g.items.length === 1 ? g.items[0] : null;
    const watched = g.items.filter((i) => i.watched).length;
    const picked = state.sel ? keys.filter((k) => state.sel.has(k)).length : 0;
    const sub = g.type === "movie" ? [one?.quality, bytes(size)].filter(Boolean).join(" · ") : `${g.items.length} episode${g.items.length > 1 ? "s" : ""} · ${bytes(size)}`;
    const canPlay = one && !isOff(one.fileType);
    // Like Stremio's own tiles: a thin ring on hover, the picture zooming a little inside its frame.
    return `<div class="dp-tile${picked ? " on" : ""}">
      <div class="dp-tframe" data-act="opengroup" data-g="${esc(g.key)}" data-type="${g.type}" data-keys="${keys.join(",")}" title="${g.type === "movie" ? (state.sel ? "Select this movie" : "Show this movie's file") : state.sel ? "Open it to pick episodes (the box picks them all)" : "Show the episodes"}">
        <div class="dp-poster dp-timg" data-meta="${esc(g.metaId)}" data-type="${g.type}"></div>
        ${selBox(keys)}${g.type === "series" ? `<span class="dp-tbadge">${picked && picked < keys.length ? `${picked}/` : ""}${g.items.length}</span>` : ""}
        ${canPlay && !state.sel ? `<button class="dp-tplay" data-act="play" data-key="${one.key}" title="Play">▶</button>` : ""}</div>
      <div class="dp-tname" data-act="opengroup" data-g="${esc(g.key)}" data-type="${g.type}" data-keys="${keys.join(",")}">${esc(g.name)}</div>
      <div class="dp-tmeta">${esc(sub)}</div>
      <div class="dp-ttags">${one ? fileTag(one) : ""}${watched ? `<span class="dp-tag">${g.type === "movie" ? "Watched" : `${watched} watched`}</span>` : ""}${g.items.some((i) => i.remote) ? `<span class="dp-tag ft-busy" title="Started from your TV or phone">📺</span>` : ""}</div></div>`;
  }
  const ACTIVE = ["downloading", "queued", "waiting", "error"];

  // ---- VPN and the Strem+ shortcut. The helper does the work (helper/vpn.mjs).
  // What the shortcut is doing with the VPN right now, in words (only while something is happening;
  // otherwise the window just says whether the VPN is on).
  const vpnPhaseText = (phase, app) => ({ connecting: `Turning ${app} on…`, opening: "Opening Stremio…",
    asking: "The VPN isn't on: answer the question on screen", "waiting-downloads": `Finishing downloads, then turning ${app} off`,
    background: "Downloading in the background", disconnecting: `Turning ${app} off…`,
    switching: `${app}: finding a new server…`, "turning-off": `Turning ${app} off (downloads paused)…` })[phase] || "";
  async function vpnSave(change) {
    if ("requireVpn" in change) {
      wanted.requireVpn = !!change.requireVpn;
      try { await SE?.saveSetting?.("requireVpn", wanted.requireVpn); } catch (_) {}
      await api("/dl/settings", { requireVpn: wanted.requireVpn }).catch(() => {});
      await refreshDownloads(); return renderPage();
    }
    try { state.vpn = await api("/vpn/settings", change); } catch (er) { showNote(er.message); }
    if ("debugPort" in change && state.vpn?.setup) { opts.customDiscord = state.vpn.setup.debugPort !== false; enforceDiscord(); }
    renderPage();
  }
  // A switch in the shortcut window (data-vpn = the helper's setting it changes, see vpn.mjs).
  const vpnSwitch = (key, label, sub, on, disabled) => `<label class="dp-vrow${disabled ? " off" : ""}"><input type="checkbox" data-vpn="${key}" ${on ? "checked" : ""} ${disabled ? "disabled" : ""}><span class="dp-switch${on && !disabled ? " on" : ""}"><i></i></span>
      <span><span class="dp-ep-t">${label}</span><span class="dp-meta">${sub}</span></span></label>`;

  // ---- The Strem+ desktop shortcut window (the green button in the Downloads page's top bar): what
  // the shortcut does, then "Create my Strem+ shortcut". The settings live in the helper (vpn.mjs), so
  // an existing shortcut follows any change; its icon turns purple when it handles the VPN.
  // The VPN app itself is chosen in DownloadAhead's ⚙ settings.
  function shortcutHtml() {
    const v = state.vpn;
    if (!v) return `<div class="dp-meta">${state.helperDown ? "The Strem+ helper isn't running, so the shortcut can't be set up right now." : "Loading…"}</div>`;
    const s = v.setup, sw = vpnSwitch, id = v.chosen, can = v.auto, appName = (v.apps[id] || {}).name || "your VPN";
    const useVpn = can && s.useVpn !== false, tv = opts.tvAddon, req = st().requireVpn !== false;
    const doing = vpnPhaseText(v.session?.phase, appName);
    const chip = doing ? `<span class="dp-vchip busy"><i></i>${esc(doing)}</span>`
      : !useVpn ? (v.connected ? `<span class="dp-vchip ok"><i></i>A VPN is on</span>` : "")
      : can ? (v.connected ? `<span class="dp-vchip ok"><i></i>${esc(appName)} is on</span>` : `<span class="dp-vchip"><i></i>${esc(appName)} is off</span>`) : "";
    const where = "the ⚙ next to DownloadAhead (Settings › Enhanced › Plugins)";
    const bgSub = !can && req ? `Needs a VPN Strem+ can turn on (pick it in ${where}), or “Only download when the VPN is on” switched off.`
      : `Downloads you send from your TV or phone start right away, even when Stremio is closed. Nothing opens on screen${can ? `: ${esc(appName)} turns on, the downloads run, then it turns off again` : ""}.`;
    return `<div class="dp-schead"><div><div class="dp-vt">Strem+ desktop shortcut</div>
        <div class="dp-meta">Choose what your shortcut does, then create it. You can change these any time: your shortcut follows them.</div></div>
        <button class="da-x" data-act="scclose" title="Close">✕</button></div>
      <div class="dp-scbody dp-vlist">
        <div class="dp-vbanner">When Stremio opens</div>
        ${sw("ownServer", "Fix silent Dolby audio", v.canOwnServer ? "Some movies and shows have Dolby sound that Stremio can't play, so they come out silent. This fixes them." : "Needs Stremio Service and the helper's ffmpeg folder.", v.canOwnServer && s.ownServer !== false, !v.canOwnServer)}
        ${sw("fullscreen", "Open fullscreen", "Stremio opens fullscreen, and the F11 key and the player's fullscreen button work together.", s.fullscreen !== false)}
        ${sw("debugPort", "Use my Strem+ Discord status", "Shows what you're watching under your name in Discord, live: “Watching Family Guy”, or “Watching Family Guy (on TV)” when it's on your TV. Stremio Enhanced's own Discord status is switched off so they don't clash.", s.debugPort !== false)}
        ${sw("restartServer", "Fresh start each time", "If part of Stremio is still running from last time, it's restarted so the options above work. Skipped while something is downloading.", s.restartServer !== false)}
        <div class="dp-vbanner">Downloads</div>
        ${sw("keepForDownloads", "Finish downloads after I close Stremio", `Downloads keep going after you close Stremio${useVpn ? ", with the VPN still on," : ""} and everything shuts off once they're done.`, s.keepForDownloads !== false)}
        ${tv ? sw("waitTv", "Check for TV downloads before shutting off", "Catches a download you've just sent from your TV or phone, so it isn't left waiting.", s.waitTv !== false) : ""}
        ${tv ? sw("background", "Download from my TV even when Stremio is closed", bgSub, s.background !== false && (can || !req), !can && req) : ""}
        <div class="dp-vbanner">Strem+ icon</div>
        ${sw("trayStay", "Keep the Strem+ icon in my taskbar", "The icon by the clock shows your downloads and what's playing on your TV, and runs your Discord status. Off: it closes when you close Stremio and nothing is downloading, and comes back the next time you use the shortcut.", s.trayStay !== false)}
        <div class="dp-vbanner">VPN ${chip}</div>
        ${sw("useVpn", "Turn my VPN on and off", can ? `The shortcut turns ${esc(appName)} on before Stremio opens, and off again when you're done.`
          : `Strem+ can do this for ${esc(new Intl.ListFormat("en").format(Object.values(v.apps).map((a) => a.name)))}, but none of them is on this PC. With another VPN app, turn it on yourself before you open Stremio. Without a VPN, there's nothing to do here.`, useVpn, !can)}
        ${!can && req ? sw("askIfVpnFails", "Ask before opening Stremio without the VPN", "If your VPN isn't on when you use the shortcut, you're asked what to do.", s.askIfVpnFails !== false) : ""}
        ${can ? `<details class="dp-scvpn"${state.scVpnOpen ? " open" : ""}><summary>VPN options</summary>
          ${sw("askIfVpnFails", "Ask before opening Stremio without the VPN", `If ${esc(appName)} isn't installed or doesn't connect within 45 seconds, you're asked what to do: try again, continue without it, or cancel.`, s.askIfVpnFails !== false, !useVpn)}
          ${sw("autoDisconnect", "Turn the VPN off when I'm done", "When you close Stremio (and any downloads have finished).", s.autoDisconnect !== false, !useVpn)}
          ${sw("closeApp", `Close ${esc(appName)} too`, "Once the VPN is off, so it isn't left running.", s.closeApp !== false, !useVpn)}
          ${sw("warnIfStillOn", "Tell me if the VPN won't turn off", `A message pops up if ${esc(appName)} is still on after the shortcut tried to turn it off.`, s.warnIfStillOn !== false, !useVpn)}
          ${sw("reconnect", "Reconnect if the VPN drops", "If the VPN drops while downloads are finishing, they pause, the VPN reconnects, and they carry on.", s.reconnect !== false, !useVpn)}
          ${id === "nordvpn" ? sw("nordLoginOff", "Stop NordVPN starting with Windows", "NordVPN can start by itself when you sign in and put your whole PC on the VPN. The shortcut turns it on only when you need it.", s.nordLoginOff !== false, !useVpn) : ""}
          <div class="dp-vbtns"><span class="dp-meta" style="flex:1">Your VPN app: <b>${esc(appName)}</b>${s.server ? ` (${esc(s.server)})` : ""}. Change it in ${where}.</span>
            <button class="da-btn ghost" data-act="vpn" data-do="${v.connected ? "disconnect" : "connect"}">${v.connected ? "Turn off now" : "Turn on now"}</button></div>
        </details>` : ""}
        <details class="dp-vadv"><summary>Where Stremio is</summary><div class="dp-vfield"><input class="dp-in" data-vpn="stremioExe" value="${esc(s.stremioExe || "")}" placeholder="${esc(v.stremioExe || "Stremio Enhanced.exe")}" maxlength="260">
          <div class="dp-meta dp-vhow">The shortcut opens ${esc(v.stremioExe || "Stremio Enhanced")}. Creating the shortcut from inside Stremio fills this in by itself.</div></div></details>
      </div>
      <div class="dp-scfoot">${state.scMade ? `<div class="dp-meta dp-vdone">✓ ${esc(state.scMade)}</div>` : `<div class="dp-meta">Puts “Strem+” on your desktop and in the Start menu${useVpn ? " (purple icon: it handles your VPN)" : ""}.</div>`}
        <button class="da-btn dp-vmake${useVpn ? "" : " dp-vmake-green"}" data-act="vpn" data-do="make-button">⚡ ${state.scMade ? "Create it again" : "Create my Strem+ shortcut"}</button></div>`;
  }
  function renderShortcut() {
    let box = document.getElementById(ID + "-sc");
    if (!state.scOpen) { box?.remove(); return; }
    if (!box) {
      injectCSS();
      box = document.createElement("div");
      box.id = ID + "-sc";
      box.innerHTML = `<div class="dp-scbox dp-vpn"></div>`;
      for (const ev of ["click", "dblclick", "mousedown", "mouseup", "wheel", "pointerdown", "keydown"]) box.addEventListener(ev, (e) => e.stopPropagation());
      box.addEventListener("click", (e) => { if (e.target === box) { state.scOpen = false; renderShortcut(); } else onPageClick(e); });
      box.addEventListener("keydown", (e) => { if (e.key === "Escape") { state.scOpen = false; renderShortcut(); } });
      box.addEventListener("change", (e) => { const el = e.target.closest("[data-vpn]"); if (el) vpnSave({ [el.dataset.vpn]: el.type === "checkbox" ? el.checked : el.value }); });
      box.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.matches("input.dp-in")) e.target.blur(); });
      box.addEventListener("toggle", (e) => { if (e.target.matches(".dp-scvpn")) state.scVpnOpen = e.target.open; }, true);
      document.body.appendChild(box);
      box.tabIndex = -1; box.focus();
    }
    if (pressedAt && Date.now() - pressedAt < 3000) return;
    if (box.contains(document.activeElement) && /^(INPUT|SELECT)$/.test(document.activeElement.tagName)) return; // typing
    const inner = box.firstElementChild, html = shortcutHtml();
    if (inner.dataset.sig !== html) { const y = inner.querySelector(".dp-scbody")?.scrollTop || 0; inner.dataset.sig = html; inner.innerHTML = html; const b = inner.querySelector(".dp-scbody"); if (b) b.scrollTop = y; }
  }
  async function openShortcut() {
    state.scOpen = true; state.scMade = ""; renderShortcut();
    await refreshDownloads(); renderShortcut();
  }
  const st = () => state.dl || {};
  // The queue as cards: one per show (episodes in queue order) and one per movie, in the order each
  // first appears in the queue.
  function queueGroups(active) {
    const m = new Map();
    for (const it of active) {
      const metaId = it.metaId || it.videoId.split(":")[0];
      const k = it.type === "movie" ? "movie:" + it.key : metaId;
      if (!m.has(k)) m.set(k, { key: k, type: it.type, metaId, name: it.type === "movie" ? it.title : it.title.split(/ S\d+E\d+/)[0], items: [] });
      m.get(k).items.push(it);
    }
    return [...m.values()];
  }
  // Put the helper's queue in this order: each key is sent to the top, last one first.
  let ordering = false;
  async function applyOrder(keys) {
    if (ordering) return;
    ordering = true;
    try { for (const k of [...keys].reverse()) await api("/dl/move", { key: k, to: "top" }).catch(() => {}); }
    finally { ordering = false; }
    await refreshDownloads(); renderPage();
  }
  // A new episode of a show that's already queued joins that show's card, so the queue is kept
  // show by show: what you see is the order things download in.
  function keepQueueGrouped(groups, active) {
    const want = groups.flatMap((g) => g.items.map((i) => i.key));
    if (!ordering && want.some((k, i) => k !== active[i].key)) applyOrder(want);
  }
  // Moving with the selection bar: a show that's fully selected moves among the shows; otherwise
  // the selected episodes move inside their show.
  function movedOrder(groups, sel, to) {
    const whole = (g) => g.items.every((i) => sel.has(i.key));
    const moveIn = (arr, picked) => {
      if (to === "top" || to === "bottom") { const a = arr.filter(picked), b = arr.filter((x) => !picked(x)); return to === "top" ? [...a, ...b] : [...b, ...a]; }
      const q = arr.slice();
      if (to === "up") { for (let i = 1; i < q.length; i++) if (picked(q[i]) && !picked(q[i - 1])) [q[i - 1], q[i]] = [q[i], q[i - 1]]; }
      else for (let i = q.length - 2; i >= 0; i--) if (picked(q[i]) && !picked(q[i + 1])) [q[i], q[i + 1]] = [q[i + 1], q[i]];
      return q;
    };
    return moveIn(groups, whole).map((g) => (whole(g) ? g : { ...g, items: moveIn(g.items, (i) => sel.has(i.key)) })).flatMap((g) => g.items.map((i) => i.key));
  }

  function renderPage() {
    const pg = document.getElementById(PAGE_ID); if (!pg) return;
    // Don't redraw between pressing and releasing the mouse: the pressed button would be replaced
    // and the click lost (the page refreshes every 2 s). The next refresh catches up.
    if (pressedAt && Date.now() - pressedAt < 3000) return;
    if (document.activeElement?.closest?.(".dp-vpn") && /^(INPUT|SELECT)$/.test(document.activeElement.tagName)) return; // typing in the shortcut window
    const body = pg.querySelector(".dp-body");
    const keep = body.scrollTop;
    const streams = state.pageKind === "streams";
    const selBtn = pg.querySelector(".dp-selbtn");
    if (selBtn) { selBtn.textContent = state.sel ? "Done" : "Select"; selBtn.classList.toggle("on", !!state.sel); }
    renderShortcut();
    const ver = pg.querySelector(".dp-ver"), verHtml = versionHtml();
    if (ver && ver.dataset.sig !== verHtml) { ver.dataset.sig = verHtml; ver.innerHTML = verHtml; }
    const tabs = pg.querySelector(".dp-tabs"), tabsHtml = pageTabs();
    if (tabs && tabs.dataset.sig !== tabsHtml) { tabs.dataset.sig = tabsHtml; tabs.innerHTML = tabsHtml; }
    if (state.helperDown) { body.innerHTML = `<div class="dp-card dp-empty">The Strem+ helper isn't running. Open Stremio with the <b>Strem+</b> button, which starts it. No button? Run the Strem+ setup again: github.com/BigBoy203/Strem_plus</div>`; return; }
    const items = state.dl?.items || [];
    const active = items.filter((i) => ACTIVE.includes(i.status));
    const ready = items.filter((i) => i.status === "done");
    const mine = streams ? active : ready; // what this tab lists (and can select)
    if (state.sel) for (const k of [...state.sel]) if (!mine.some((i) => i.key === k)) state.sel.delete(k);
    const readyBytes = ready.reduce((a, i) => a + (i.size || 0), 0);
    const autoDel = state.dl?.autoDelete !== false;
    const st = state.dl || {};
    const keepBtn = (it) => `<button class="da-btn ghost dp-pin dp-keep${it.keep ? " on" : ""}" data-act="keep" data-key="${it.key}"
      title="${it.keep ? "Kept: never deleted automatically. Click to stop keeping it." : "Keep this episode: never delete it automatically"}">📌</button>`;
    const tabLink = (kind, text) => `<a class="dp-link dp-tablink" data-act="tab" data-kind="${kind}">${text}</a>`;
    let h = "";

    if (streams) {
      // ---- Download Streams: how downloads run, then the queue.
      const bits = [];
      if (st.paused) bits.push(`<span class="dp-warn">Downloads are paused</span> <a class="dp-link dp-tablink" data-act="resume">Resume</a>`);
      if ("requireVpn" in st) bits.push(!st.requireVpn ? "Downloads don't wait for a VPN"
        : st.vpn ? `<span class="da-ok">VPN connected</span>` : `<span class="dp-warn">No VPN connected: torrent downloads wait for it</span>`);
      if (opts.tvAddon) bits.push(!st.remote ? `<span class="dp-warn">Update the Strem+ helper to take downloads from the TV</span>`
        : !st.remote.enabled ? `<span class="dp-warn">TV add-on not found: install Personal Downloads, or type its address in ⚙</span>`
        : Date.now() - (st.remote.lastOk || 0) < 60_000 ? `<span class="da-ok">TV add-on connected</span>${st.remote.lastError ? ` · <span class="dp-warn">${esc(st.remote.lastError)}</span>` : ""}`
        : `<span class="dp-warn">TV add-on: ${esc(st.remote.lastError || "not reached yet")}</span>`);
      h += `<div class="dp-card dp-folder">
        <div class="dp-fl"><div class="dp-lbl">Downloading to</div><div class="dp-path">${st.folder ? esc(st.folder) : "No folder chosen yet"}</div>
          <div class="dp-meta">${st.free != null ? bytes(st.free) + " free" : ""}${active.length ? ` · ${active.length} in the queue` : ""}${st.sizeLimitGB
            ? ` · <span title="Change it with the ⚙ next to DownloadAhead in Settings › Enhanced › Plugins">${bytes(st.usedBytes || 0)} of ${limitName(st.sizeLimitGB)} limit used</span>` : ""}</div>
          ${bits.length ? `<div class="dp-meta dp-status" title="Change these with the ⚙ next to DownloadAhead in Settings › Enhanced › Plugins">${bits.join(" · ")}</div>` : ""}</div>
        <div class="dp-actions">${parallelBtn()}${st.folder ? "" : `<button class="da-btn" data-act="folder">Choose folder</button>`}</div>
        ${"requireVpn" in st ? `<div class="dp-toggle-row" data-act="reqvpn">
          <div class="dp-switch${st.requireVpn !== false ? " on" : ""}"><i></i></div>
          <div><div class="dp-ep-t">Only download when the VPN is on</div>
            <div class="dp-meta">${st.requireVpn !== false
              ? "On: downloads wait until your VPN is connected, and pause if it drops (they carry on where they left off). Don't use a VPN? Switch this off."
              : "Off: downloads run whether or not a VPN is on."}</div></div></div>` : ""}</div>`;
      if (state.sel) h += selBar(items);
      if (active.length) {
        // One card per show (and per movie), its episodes inside in queue order, a gap between
        // cards. The queue itself is kept in this order (see keepQueueGrouped), so what you see is
        // what downloads next.
        const groups = queueGroups(active);
        keepQueueGrouped(groups, active);
        const flat = groups.flatMap((g) => g.items);
        const firstWaiting = flat.find((x) => x.status !== "downloading");
        const running = active.filter((i) => i.status === "downloading");
        const speed = running.reduce((a, i) => a + (i.speed || 0), 0);
        const left = active.reduce((a, i) => a + Math.max(0, (i.size || 0) - (i.done || 0)), 0);
        h += `<div class="dp-sec">Queue <span class="dp-count">${active.length}</span><span class="dp-qsum">${running.length} downloading${speed ? ` · ${bytes(speed)}/s` : ""}${left ? ` · ${bytes(left)} to go` : ""}${speed && left ? ` · about ${fmtDur(left / speed)}` : ""}</span></div>`;
        h += groups.map((g, gi) => {
          const keys = g.items.map((i) => i.key);
          const size = g.items.reduce((a, i) => a + (i.size || 0), 0), done = g.items.reduce((a, i) => a + Math.min(i.size || 0, i.done || 0), 0);
          const gRunning = g.items.filter((i) => i.status === "downloading");
          const gSpeed = gRunning.reduce((a, i) => a + (i.speed || 0), 0);
          const gArrows = state.sel || groups.length < 2 ? "" : `<div class="dp-move">
              <button class="da-btn ghost dp-mv" data-act="gmove" data-g="${esc(g.key)}" data-to="up" title="Move this ${g.type === "movie" ? "movie" : "show"} up the queue" ${gi === 0 ? "disabled" : ""}>▲</button>
              <button class="da-btn ghost dp-mv" data-act="gmove" data-g="${esc(g.key)}" data-to="down" title="Move this ${g.type === "movie" ? "movie" : "show"} down the queue" ${gi === groups.length - 1 ? "disabled" : ""}>▼</button></div>`;
          const head = `<div class="dp-qhead">${selBox(keys)}<div class="dp-poster" data-meta="${esc(g.metaId)}" data-type="${g.type}" ${gotoAttrs(g.type, g.metaId)}></div>
            <div class="dp-main"><div class="dp-show-name"><span class="dp-link" ${gotoAttrs(g.type, g.metaId)}>${esc(g.name)}</span></div>
              <div class="dp-meta">${g.type === "movie" ? "Movie" : `${g.items.length} episode${g.items.length > 1 ? "s" : ""}`}${gRunning.length ? ` · ${gRunning.length} downloading${gSpeed ? ` at ${bytes(gSpeed)}/s` : ""}` : " · waiting"}${size ? ` · ${bytes(done)} of ${bytes(size)}` : ""}</div>
              ${g.items.length > 1 && size ? `<div class="da-bar"><i style="width:${((done / size) * 100).toFixed(1)}%"></i></div>` : ""}</div>${gArrows}</div>`;
          const rows = g.items.map((it, i) => {
            const pct = it.size ? (it.done / it.size) * 100 : 0;
            const label = g.type === "movie" ? (it.quality || "Movie") : (it.title.replace(g.name, "").trim() || it.title);
            const eArrows = state.sel || g.items.length < 2 ? "" : `<div class="dp-move">
                <button class="da-btn ghost dp-mv" data-act="emove" data-key="${it.key}" data-to="up" title="Move up within this show" ${i === 0 ? "disabled" : ""}>▲</button>
                <button class="da-btn ghost dp-mv" data-act="emove" data-key="${it.key}" data-to="down" title="Move down within this show" ${i === g.items.length - 1 ? "disabled" : ""}>▼</button></div>`;
            return `<div class="dp-ep dp-qrow${state.sel?.has(it.key) ? " on" : ""}">${selBox([it.key])}
              <div class="dp-main"><div class="dp-ep-t"><span class="dp-link" ${gotoAttrs(it.type, g.metaId, it.videoId)}>${esc(label)}</span>${fileTag(it)}${remoteTag(it)}${it === firstWaiting ? `<span class="dp-tag ft-busy">Next up</span>` : ""}</div>
                <div class="dp-rel" title="${esc(it.release || it.filename)}">${esc(it.quality && g.type !== "movie" ? it.quality + " · " : "")}${esc(it.release || it.filename)}</div>
                <div class="da-bar"><i style="width:${pct.toFixed(1)}%"></i></div>
                <div class="dp-meta">${statusLine(it)}${it.status === "downloading" && eta(it) != null ? " · " + fmtDur(eta(it)) : ""}</div></div>
              ${eArrows}${formatBtn(it)}${keepBtn(it)}
              <button class="da-x${state.confirmKey === it.key ? " sure" : ""}" data-act="remove" data-key="${it.key}" title="Cancel and delete">${state.confirmKey === it.key ? "Delete?" : "✕"}</button></div>`;
          }).join("");
          return `<div class="dp-card dp-qgroup${state.sel && keys.every((k) => state.sel.has(k)) ? " on" : ""}">${head}${rows}</div>`;
        }).join("");
      } else {
        h += `<div class="dp-card dp-empty">Nothing downloading right now.<br><span class="dp-meta">Use the download button on an episode, on a stream in the stream list, or in the player${opts.tvAddon ? ", or pick “⬇ Send to PC” on your TV or phone" : ""}.${ready.length ? `<br>Finished downloads are in ${tabLink("library", "Personal Downloads")}.` : ""}</span></div>`;
      }
    } else {
      // ---- Personal Downloads: the folder and its settings (with the file type guide), then Shows and Movies.
      h += `<div class="dp-card dp-folder">
        <div class="dp-fl"><div class="dp-lbl">Download folder</div><div class="dp-path">${st.folder ? esc(st.folder) : "Not chosen yet"}</div>
          <div class="dp-meta">${st.free != null ? bytes(st.free) + " free" : ""}${ready.length ? ` · ${ready.length} ready (${bytes(readyBytes)})` : ""}${active.length ? ` · ${tabLink("streams", `${active.length} downloading`)}` : ""}</div>
          ${checkSummary()}</div>
        <div class="dp-actions"><button class="da-btn" data-act="folder">${st.folder ? "Change folder" : "Choose folder"}</button>
          ${st.folder ? `<button class="da-btn ghost" data-act="open">Open in Explorer</button>` : ""}
          ${st.folder ? `<button class="da-btn ghost" data-act="check" ${(st.check && st.checkPending) || st.detecting ? "disabled" : ""}
            title="Finds downloads in the folder that are missing from this page and adds them back, then checks your MP4 and MOV downloads for damaged audio (which makes Stremio stop with 'Error occurred when decoding') and repairs it">${st.detecting ? "Looking..." : st.check && st.checkPending ? "Checking..." : "Check files"}</button>` : ""}</div>
        <div class="dp-toggle-row" data-act="autodel">
          <div class="dp-switch${autoDel ? " on" : ""}"><i></i></div>
          <div><div class="dp-ep-t">Delete after watching</div>
            <div class="dp-meta">${autoDel
              ? `On: an episode is deleted once you've watched ${Math.round(WATCHED_AT * 100)}% of it, unless you keep it (📌).${opts.tvAddon ? " Watched on your TV or phone: deleted a day later." : ""}`
              : "Off: nothing is deleted automatically. Delete episodes yourself with ✕."}</div></div></div>
        ${st.canConvert ? `<div class="dp-toggle-row" data-act="convert">
          <div class="dp-switch${st.convertToMp4 !== false ? " on" : ""}"><i></i></div>
          <div><div class="dp-ep-t">Auto-convert to MP4</div>
            <div class="dp-meta">${st.convertToMp4 !== false
              ? `On: downloads are converted to MP4 automatically so they play smoothly. Use Keep original on any you want as they are.${st.audioLang
                ? ` With several audio tracks, the ${st.audioLang === "first" ? "first one" : esc(langName(st.audioLang)) + " one"} is kept (change it with the ⚙ next to DownloadAhead in Settings › Enhanced › Plugins).` : ""}`
              : "Off: nothing is converted unless you pick a type from Convert."}</div></div></div>` : ""}
        ${helpBox()}</div>`;
      if (state.sel) h += selBar(items);

      // Shows and Movies as separate grids of cards, like the Library. Click one to see its
      // episodes (or the movie's file) with everything you can do to them.
      const { shows, movies } = readyGroups(ready);
      const open = state.openGroup && [...shows, ...movies].find((g) => g.key === state.openGroup);
      if (state.openGroup && !open) state.openGroup = null;
      if (open) {
        const g = open;
        const size = g.items.reduce((a, i) => a + (i.size || 0), 0);
        const gMeta = g.metaId || g.items[0].videoId.split(":")[0];
        h += `<div class="dp-crumb"><button class="da-btn ghost dp-sm" data-act="closegroup">← All shows and movies</button></div>`;
        h += `<div class="dp-card dp-show"><div class="dp-show-h">${selBox(g.items.map((i) => i.key))}<div class="dp-poster big" data-meta="${esc(g.metaId)}" data-type="${g.type}" ${gotoAttrs(g.type, gMeta)}></div>
          <div><div class="dp-show-name"><span class="dp-link" ${gotoAttrs(g.type, gMeta)}>${esc(g.name)}</span></div><div class="dp-meta">${g.type === "movie" ? "Movie" : `${g.items.length} episode${g.items.length > 1 ? "s" : ""}`} · ${bytes(size)}</div></div></div>`;
        const seasons = new Map();
        for (const it of g.items.sort((a, b) => ((epOf(a)?.s || 0) - (epOf(b)?.s || 0)) || ((epOf(a)?.e || 0) - (epOf(b)?.e || 0)))) {
          const s = epOf(it)?.s; if (!seasons.has(s)) seasons.set(s, []); seasons.get(s).push(it);
        }
        for (const [s, eps] of seasons) {
          if (s != null) h += `<div class="dp-season">${selBox(eps.map((i) => i.key))}<span>Season ${s}</span></div>`;
          h += eps.map((it) => `<div class="dp-ep${state.sel?.has(it.key) ? " on" : ""}">${selBox([it.key])}${keepBtn(it)}<div class="dp-main"><div class="dp-ep-t"><span class="dp-link" ${gotoAttrs(it.type, gMeta, it.videoId)}>${esc(it.title.replace(g.name, "").trim() || it.title)}</span>${fileTag(it)}${remoteTag(it)}${it.watched ? ` <span class="dp-tag"${it.deleteAt ? ` title="You watched this on your TV or phone. Click 📌 to keep it."` : ""}>Watched${deleteNote(it)}</span>` : ""}</div>
            <div class="dp-rel" title="${esc(it.release || it.filename)}">${esc(it.quality ? it.quality + " · " : "")}${bytes(it.size)} · downloaded ${new Date(it.finishedAt || it.addedAt).toLocaleDateString()}</div>
            <div class="dp-meta">${esc(playbackNote(it))}</div></div>
            ${formatBtn(it)}
            ${isOff(it.fileType) ? `<button class="da-btn" disabled title="${esc(it.fileType)} is turned off. Turn it back on in the file types guide, or convert this file.">▶ Play</button>`
              : `<button class="da-btn" data-act="play" data-key="${it.key}">▶ Play</button>`}
            <button class="da-btn ghost dp-sm" data-act="open" data-key="${it.key}" title="Show in Explorer">📂</button>
            <button class="da-x${state.confirmKey === it.key ? " sure" : ""}" data-act="remove" data-key="${it.key}" title="Delete">${state.confirmKey === it.key ? "Delete?" : "✕"}</button></div>`).join("");
        }
        h += `</div>`;
      } else {
        if (shows.length) h += `<div class="dp-sec">Shows <span class="dp-count">${shows.length}</span></div><div class="dp-grid">${shows.map(tile).join("")}</div>`;
        if (movies.length) h += `<div class="dp-sec">Movies <span class="dp-count">${movies.length}</span></div><div class="dp-grid">${movies.map(tile).join("")}</div>`;
      }
      if (!ready.length) {
        h += `<div class="dp-card dp-empty">Nothing downloaded yet.<br><span class="dp-meta">${active.length ? `${active.length} on the way: see ${tabLink("streams", "Download Streams")}.` : "Use the download button on an episode, on a stream in the stream list, or in the player."}</span></div>`;
      }
    }

    body.innerHTML = h;
    body.scrollTop = keep;
    body.querySelector(".dp-help")?.addEventListener("toggle", (e) => { state.helpOpen = e.target.open; });
    // Open a menu upwards when it would run off the bottom of the page, but only if it fits above.
    const menu = body.querySelector(".dp-menu:not(.up)");
    if (menu) {
      const r = menu.getBoundingClientRect(), br = body.getBoundingClientRect(), btn = menu.previousElementSibling?.getBoundingClientRect();
      if (r.bottom > br.bottom - 8 && btn && btn.top - r.height - 6 > br.top) menu.classList.add("up");
    }
    // Posters from Cinemeta (cached).
    body.querySelectorAll(".dp-poster[data-meta]").forEach(async (el) => {
      if (!el.dataset.meta) return;
      const meta = await metaInfo(el.dataset.type || "series", el.dataset.meta);
      if (meta.poster) el.style.backgroundImage = `url("${meta.poster}")`;
    });
  }

  // ------------------------------------------------------------------ top bar button
  // A Downloads button in Stremio's top bar (before fullscreen): how many are downloading and how
  // fast. Hover it for each running download with its torrent's numbers (peers connected from the
  // streaming server, seeders from the trackers via the helper's /scrape); click it for Download Streams.
  const ENGINE = "http://127.0.0.1:11470";
  const torrentInfo = new Map(); // infoHash -> { at, peers, swarm, seeders, leechers }
  const COMMON_TRACKERS = ["udp://tracker.opentrackr.org:1337/announce", "udp://open.stealth.si:80/announce", "udp://tracker.torrent.eu.org:451/announce", "udp://exodus.desync.com:6969/announce"];
  async function loadTorrentInfo(it) {
    const hash = it.infoHash;
    const old = torrentInfo.get(hash);
    if (old && Date.now() - old.at < 4000) return old;
    const t = { ...(old || {}), at: Date.now() };
    torrentInfo.set(hash, t);
    try { const j = await (await fetch(`${ENGINE}/${hash}/stats.json`, { cache: "no-store" })).json(); t.peers = j.peers; t.swarm = j.swarmSize; } catch (_) {}
    if (!old?.scrapedAt || Date.now() - old.scrapedAt > 60_000) {
      // The helper asks each tracker (the stream's own, plus a few big public ones); the best answer wins.
      const tr = [...new Set([...(it.sources || []).filter((x) => x.startsWith("tracker:")).map((x) => x.slice(8)), ...COMMON_TRACKERS])].slice(0, 12);
      try {
        const j = await (await fetch(`${HELPER}/scrape?hash=${hash}&${tr.map((x) => "tr=" + encodeURIComponent(x)).join("&")}`, { cache: "no-store" })).json();
        const ok = (j.trackers || []).filter((x) => x.ok);
        if (ok.length) { t.seeders = Math.max(...ok.map((x) => x.seeders || 0)); t.leechers = Math.max(...ok.map((x) => x.leechers || 0)); }
        t.scrapedAt = Date.now();
      } catch (_) {}
    }
    return t;
  }
  function hudNumbers() {
    const items = state.dl?.items || [];
    const running = items.filter((i) => i.status === "downloading"), waiting = items.filter((i) => ["queued", "waiting", "error"].includes(i.status));
    return { running, waiting, speed: running.reduce((a, i) => a + (i.speed || 0), 0) };
  }
  function ensureHud() {
    document.querySelectorAll('nav[class*="horizontal-nav-bar-container-"] [class*="buttons-container-"]').forEach((btns) => {
      let b = btns.querySelector(":scope > .da-hud");
      if (!b) {
        injectCSS();
        b = document.createElement("div");
        b.className = "da-hud"; b.tabIndex = -1;
        b.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); closeHudPop(); openPage("streams"); });
        b.addEventListener("mouseenter", () => openHudPop(b));
        b.addEventListener("mouseleave", () => closeHudPop(400));
        btns.prepend(b);
      }
      const { running, waiting, speed } = hudNumbers();
      const html = `${ICON}${running.length ? `<b class="da-hud-n">${running.length}</b><span>${bytes(speed)}/s</span>` : waiting.length ? `<span>${waiting.length} waiting</span>` : ""}`;
      if (b.dataset.sig !== html) { b.dataset.sig = html; b.innerHTML = html; b.classList.toggle("busy", !!running.length); }
      b.title = running.length ? "" : waiting.length ? `${waiting.length} waiting to download: open Download Streams` : "Downloads";
    });
  }
  let hudPop = null, hudTimer = null, hudCloseT = null;
  function openHudPop(anchor) {
    clearTimeout(hudCloseT);
    const { running, waiting } = hudNumbers();
    if (!running.length && !waiting.length) return;
    if (!hudPop) {
      hudPop = document.createElement("div");
      hudPop.id = ID + "-hudpop";
      hudPop.addEventListener("mouseenter", () => clearTimeout(hudCloseT));
      hudPop.addEventListener("mouseleave", () => closeHudPop(300));
      hudPop.addEventListener("click", (e) => { if (e.target.closest("[data-act=open]")) { closeHudPop(); openPage("streams"); } });
      document.body.appendChild(hudPop);
    }
    const r = anchor.getBoundingClientRect();
    hudPop.style.top = Math.round(r.bottom + 8) + "px";
    hudPop.style.right = Math.max(8, Math.round(innerWidth - r.right)) + "px";
    renderHudPop();
    clearInterval(hudTimer);
    hudTimer = setInterval(() => refreshDownloads().then(renderHudPop), 2000);
  }
  function closeHudPop(delay = 0) {
    clearTimeout(hudCloseT);
    hudCloseT = setTimeout(() => { hudPop?.remove(); hudPop = null; clearInterval(hudTimer); }, delay);
  }
  async function renderHudPop() {
    if (!hudPop) return;
    const { running, waiting, speed } = hudNumbers();
    const left = [...running, ...waiting].reduce((a, i) => a + Math.max(0, (i.size || 0) - (i.done || 0)), 0);
    const st = state.dl || {};
    const infos = await Promise.all(running.map((it) => (it.infoHash ? loadTorrentInfo(it) : null)));
    if (!hudPop) return;
    const rows = running.map((it, i) => {
      const pct = it.size ? (it.done / it.size) * 100 : 0, t = infos[i];
      const torrent = t ? [t.peers != null && `${t.peers} peer${t.peers === 1 ? "" : "s"} connected`, t.seeders != null && `${t.seeders} seeders`, t.leechers != null && `${t.leechers} leechers`, t.swarm && `${t.swarm} in the swarm`].filter(Boolean).join(" · ") : "Direct link";
      return `<div class="hp-row"><div class="hp-t">${esc(it.title)}</div>
        <div class="da-bar"><i style="width:${pct.toFixed(1)}%"></i></div>
        <div class="hp-s">${Math.floor(pct)}% · ${bytes(it.speed)}/s · ${bytes(it.done)} of ${bytes(it.size)}${eta(it) != null ? " · " + fmtDur(eta(it)) : ""}</div>
        <div class="hp-s hp-tor">${esc(torrent)}</div></div>`;
    }).join("");
    hudPop.innerHTML = `<div class="hp-h">${st.paused ? "Downloads paused · " : ""}${running.length ? `${running.length} downloading · ${bytes(speed)}/s` : "Nothing downloading right now"}${waiting.length ? ` · ${waiting.length} waiting` : ""}</div>
      <div class="hp-s">${left ? `${bytes(left)} to go${speed ? ` · about ${fmtDur(left / speed)}` : ""}` : ""}${"requireVpn" in st && st.requireVpn ? ` · ${st.vpn ? '<span class="da-ok">VPN on</span>' : '<span class="dp-warn">No VPN: torrents wait</span>'}` : ""}</div>
      ${rows}${!running.length && waiting[0]?.error ? `<div class="hp-s dp-warn">${esc(waiting[0].error)}</div>` : ""}
      <button class="da-btn ghost hp-open" data-act="open">Open Download Streams</button>`;
  }
  // Keep the numbers fresh while nothing else is asking the helper (the Downloads page and the
  // player menu refresh on their own): every 3 s while something downloads, else every 15 s.
  let hudAt = 0;
  setInterval(() => {
    if (document.hidden || document.getElementById(PAGE_ID) || state.open) return;
    const busy = hudNumbers().running.length > 0;
    if (Date.now() - hudAt < (busy ? 3000 : 15000)) return;
    hudAt = Date.now();
    refreshDownloads().then(ensureHud);
  }, 1000);

  // ------------------------------------------------------------------ player button
  const ICON = `<svg viewBox="0 0 512 512"><path d="M232 64a24 24 0 0 1 48 0v214l70-70a24 24 0 0 1 34 34L273 353a24 24 0 0 1-34 0L128 242a24 24 0 0 1 34-34l70 70zM96 400h320a24 24 0 0 1 0 48H96a24 24 0 0 1 0-48z"/></svg>`;
  function ensureButton() {
    if (!onPlayer() || document.getElementById(ID + "-btn")) return;
    const menu = document.querySelector('[class*="control-bar-buttons-menu-container-"]');
    const sibling = menu?.querySelector('[class*="control-bar-button-"]:not([id])');
    if (!sibling) return;
    const btn = document.createElement("div");
    btn.id = ID + "-btn"; btn.tabIndex = -1; btn.title = "Download ahead";
    btn.className = sibling.className.replace(/\bdisabled\b/, "");
    btn.innerHTML = ICON;
    const svgClass = sibling.querySelector("svg")?.getAttribute("class");
    if (svgClass) btn.querySelector("svg").setAttribute("class", svgClass);
    btn.addEventListener("click", (e) => { e.stopPropagation(); toggle(); });
    menu.insertBefore(btn, menu.firstChild);
  }

  // ------------------------------------------------------------------ route + watched tracking
  async function onRoute() {
    const prev = state.player;
    state.player = onPlayer() ? await parsePlayer() : null;
    if (prev?.videoId && prev.videoId !== state.player?.videoId) api("/dl/left", { videoId: prev.videoId }).catch(() => {});
    if (!state.player) close();
    document.getElementById(ID + "-toast")?.remove();
    state.next = null; state.nextErr = "";
    if (state.player) {
      await refreshDownloads();
      const it = itemFor(state.player.videoId);
      const fromDisk = String(state.player.stream?.url || "").startsWith(HELPER);
      if (it?.status === "done" && !fromDisk && !state.toastDismissed.has(state.player.videoId)) showToast();
      if (state.open) findNext().then(() => { if (state.next) state.next.forVideo = state.player?.videoId; render(); });
    }
  }

  setInterval(() => {
    if (state.open && document.querySelector('[class*="menu-layer-"]')) close();
    if (location.hash !== state.route) {
      // This runs once a second, so it can notice a section change after you've already opened
      // Downloads over the new section: close it only if you've since left that section.
      state.route = location.hash; if (pageRoute !== null && routeOf(location.hash) !== pageRoute) closePage(); onRoute();
      // "Stream it" was chosen for one episode's stream list; forget that once you leave it.
      if (state.streamChosenFor && pickVideoId()?.videoId !== state.streamChosenFor) state.streamChosenFor = null;
    }
    ensureButton();
    ensureNavItem();
    ensureHud();
    // Download mode ends if you leave the episode's stream list.
    if (state.pickMode && !pickVideoId() && Date.now() - state.pickMode.at > 4000) state.pickMode = null;
    updatePickBanner();
    decorateStreams();
    if (document.querySelector(ROW) || document.querySelector(STREAMS)) {
      decorateRows();
      if (!state.rowsRefreshedAt || Date.now() - state.rowsRefreshedAt > 5000) { state.rowsRefreshedAt = Date.now(); refreshDownloads(); }
    }

    // Watched: once WATCHED_AT of the episode has played, tell the helper (it deletes the file
    // after the player lets go of it).
    const p = state.player;
    if (p?.videoId && !state.watchedSent.has(p.videoId) && !state.pbBusy) {
      state.pbBusy = true;
      playback().then((pb) => {
        if (!pb || !(pb.duration > 60) || pb.time / pb.duration < WATCHED_AT || state.watchedSent.has(p.videoId) || state.player?.videoId !== p.videoId) return;
        state.watchedSent.add(p.videoId);
        api("/dl/watched", { videoId: p.videoId }).catch(() => state.watchedSent.delete(p.videoId));
      }).finally(() => { state.pbBusy = false; });
    }
  }, 1000);

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && document.getElementById(PAGE_ID)) {
      e.preventDefault(); e.stopPropagation();
      if (state.menuKey) { state.menuKey = null; renderPage(); }
      else if (state.sel) { state.sel = null; renderPage(); }
      else if (state.openGroup) { state.openGroup = null; renderPage(); }
      else closePage();
    }
  }, true);

  window.addEventListener("beforeunload", () => {
    if (state.player?.videoId) navigator.sendBeacon?.(HELPER + "/dl/left", new Blob([JSON.stringify({ videoId: state.player.videoId })], { type: "text/plain" }));
  });
})();
