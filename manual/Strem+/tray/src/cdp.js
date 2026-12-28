import http from "node:http";
import zlib from "node:zlib";
import WebSocket from "ws";
import { log } from "./log.js";

// Real-time playback + navigation reader for Stremio Enhanced via the Chrome DevTools Protocol.
// Enhanced is an Electron wrapper around web.stremio.com. Each poll reads the route hash for what's on
// screen, and position/pause/duration from whichever player is in use: web.stremio.com's HTML5 <video>,
// or (Stremio Enhanced 1.3.0+, Dec 2026) its built-in mpv player, which draws onto a <canvas> and is
// read through StremioEnhancedAPI.getProperty (mpv property names, values come back as strings).
// Requires Enhanced launched with --remote-debugging-port=9222 --remote-allow-origins=*.

const HOST = "127.0.0.1";
const PORT = 9222;

// Parses the route hash into a structured view. Player route: #/player/<streamBlob>/.../<type>/<imdbId>/<videoId>.
// Browse routes: #/detail/<type>/<imdbId>[/<videoId>], #/search?search=<q>, #/discover/..., #/library/..., #/, ...
const READ_EXPR = `(async () => {
  const h = location.hash || "";
  const qi = h.indexOf("?");
  const pathPart = (qi >= 0 ? h.slice(0, qi) : h).replace(/^#\\/?/, "");
  const query = qi >= 0 ? h.slice(qi + 1) : "";
  const segs = pathPart.split("/").filter(Boolean);
  // Download Ahead's Downloads page is an overlay that doesn't change the address, so look for it.
  // On the player, playback wins.
  const section = segs[0] !== "player" && document.getElementById("dlahead-page") ? "downloads" : segs[0] || "home";
  const dec = (x) => { try { return decodeURIComponent(x || ""); } catch (_) { return x || null; } };
  const r = window.__rpc || (window.__rpc = {});

  if (section === "player") {
    const type = segs[segs.length - 3] || null;
    const imdbId = segs[segs.length - 2] || null;
    const videoId = dec(segs[segs.length - 1]);
    const v = document.querySelector("video");
    // No <video>: the mpv player is in use. Each property read is capped so a stuck player can't hang the poll.
    let m = null;
    const api = window.StremioEnhancedAPI;
    // mpv may also leave a stand-in <video> ("stremio-shell-bridge-video") that copies its clock but not buffering.
    const standIn = v && (v.classList.contains("stremio-shell-bridge-video") || "__enhancedMainPatched" in v);
    if ((standIn || !(v && (v.currentSrc || v.src))) && api && typeof api.getProperty === "function") {
      const get = (p) => Promise.race([Promise.resolve().then(() => api.getProperty(p)).catch(() => null), new Promise((res) => setTimeout(() => res(null), 1500))]);
      const [path, pos, dur, pause, cache, seeking, eof, idle] = await Promise.all(
        ["path", "time-pos", "duration", "pause", "paused-for-cache", "seeking", "eof-reached", "idle-active"].map(get));
      const num = (x) => { const n = parseFloat(x); return Number.isFinite(n) ? n : null; };
      const yes = (x) => x === true || x === "yes";
      if (path && !yes(idle)) m = { src: String(path), time: num(pos), duration: num(dur), paused: yes(pause), buffering: yes(cache) || yes(seeking), eof: yes(eof) };
    }
    const src = m ? m.src : v ? v.currentSrc || v.src || "" : "";
    // On a direct episode switch the <video> can briefly still hold the previous episode's file, so the
    // old position would show under the new title. Ignore exactly that file (the last one seen while
    // the previous episode was live) until the source changes. Not "whatever is loaded at the first read
    // after the switch": downloaded episodes load instantly, so that was often already the NEW file and
    // the status stuck on "Loading…" for the whole episode. Released after 10 s regardless, e.g. when
    // consecutive episodes are in the same file. Entering the player from browsing (r.vid null) has
    // nothing stale, even when reopening the same stream.
    const now = Date.now();
    if (videoId !== r.vid) { r.staleSrc = r.vid ? r.lastSrc || null : null; r.staleAt = now; r.vid = videoId; }
    if (r.staleSrc && ((src && src !== r.staleSrc) || now - r.staleAt > 10000)) r.staleSrc = null;
    const live = src && src !== r.staleSrc && (m ? m.time != null : v && v.readyState > 0);
    if (live) r.lastSrc = src;
    const out = { section: "player", onPlayer: true, type, imdbId, videoId, streamBlob: segs[1] ? dec(segs[1]) : null, player: m ? "mpv" : "html5" };
    if (!live) return JSON.stringify({ ...out, time: null, paused: null, duration: null, eof: false, buffering: false });
    if (m) return JSON.stringify({ ...out, time: m.time, paused: m.paused, duration: m.duration > 0 ? m.duration : null, eof: m.eof, buffering: m.buffering });
    return JSON.stringify({
      ...out,
      time: v.currentTime,
      paused: v.paused,
      duration: Number.isFinite(v.duration) && v.duration > 0 ? v.duration : null,
      eof: v.ended,
      buffering: v.seeking || (!v.paused && v.readyState < 3),
    });
  }

  r.vid = null; r.lastSrc = null; // left the player
  let bType = null, bImdb = null, bVideo = null, q = null;
  if (section === "detail") { bType = segs[1] || null; bImdb = segs[2] || null; bVideo = dec(segs[3]) || null; }
  else if (section === "search") { try { const sp = new URLSearchParams(query); q = sp.get("search") || sp.get("query"); } catch (_) {} }
  else if (section === "discover" || section === "library") { bType = segs[2] || segs[1] || null; }
  return JSON.stringify({ section, onPlayer: false, browse: { type: bType, imdbId: bImdb, videoId: bVideo, query: q } });
})()`;

// Decode the deflate+base64 stream blob from the player route → { source, quality }.
const streamCache = new Map();
function decodeStream(blob) {
  if (!blob) return null;
  if (streamCache.has(blob)) return streamCache.get(blob);
  let info = null;
  try {
    const raw = Buffer.from(blob, "base64");
    let json = null;
    for (const fn of [zlib.inflateSync, zlib.inflateRawSync, zlib.gunzipSync]) {
      try { json = fn(raw).toString("utf8"); break; } catch (_) {}
    }
    if (json) info = parseStreamInfo(JSON.parse(json));
  } catch (_) {}
  if (streamCache.size > 64) streamCache.clear();
  streamCache.set(blob, info);
  return info;
}

function parseStreamInfo(stream) {
  const name = String(stream.name || stream.title || "");
  const text = `${name} ${stream.description || ""} ${stream.behaviorHints?.filename || ""}`;
  const source = name.split("\n")[0].replace(/\[[^\]]*\]/g, "").trim() || null;
  const tags = [];
  if (/\b(2160p|4k|uhd)\b/i.test(text)) tags.push("4K");
  else if (/\b1080p\b/i.test(text)) tags.push("1080p");
  else if (/\b720p\b/i.test(text)) tags.push("720p");
  else if (/\b480p\b/i.test(text)) tags.push("480p");
  if (/\bdolby.?vision\b|\bdovi\b|(?<![a-z])dv(?![a-z])/i.test(text)) tags.push("DV");
  if (/\bhdr10?\+?\b|\bhdr\b/i.test(text)) tags.push("HDR");
  return { source: source || null, quality: tags.join(" ") || null };
}

export function createCdpSource() {
  let ws = null;
  let connected = false;
  let msgId = 0;
  const pending = new Map();

  function getJSON(path) {
    return new Promise((resolve, reject) => {
      const req = http.get({ host: HOST, port: PORT, path, timeout: 3000 }, (res) => {
        let d = "";
        res.on("data", (c) => (d += c));
        res.on("end", () => {
          try { resolve(JSON.parse(d)); } catch (e) { reject(e); }
        });
      });
      req.on("error", reject);
      req.on("timeout", () => req.destroy(new Error("CDP HTTP timeout")));
    });
  }

  function rpc(method, params = {}) {
    return new Promise((resolve, reject) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return reject(new Error("CDP socket not open"));
      const id = ++msgId;
      const timer = setTimeout(() => {
        if (pending.delete(id)) reject(new Error(`CDP ${method} timed out`));
      }, 5000);
      if (typeof timer.unref === "function") timer.unref();
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  function teardown() {
    connected = false;
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer);
      reject(new Error("CDP disconnected"));
    }
    pending.clear();
    if (ws) {
      try { ws.removeAllListeners(); ws.close(); } catch (_) {}
      ws = null;
    }
  }

  async function connectOnce() {
    const targets = await getJSON("/json");
    const page = targets.find((t) => t.type === "page" && /web\.stremio\.com/.test(t.url));
    if (!page || !page.webSocketDebuggerUrl) throw new Error("no web.stremio.com page target");

    ws = new WebSocket(page.webSocketDebuggerUrl, { origin: "http://localhost", perMessageDeflate: false });
    ws.on("message", (data) => {
      let m;
      try { m = JSON.parse(data); } catch (_) { return; }
      const p = m.id != null && pending.get(m.id);
      if (p) {
        clearTimeout(p.timer);
        pending.delete(m.id);
        m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
      }
    });
    await new Promise((resolve, reject) => {
      ws.once("open", resolve);
      ws.once("error", reject);
    });
    // Handshake succeeded — attach the permanent lifecycle handlers now (so they don't overlap the
    // one-shot error listener above and double-teardown on a failed connect).
    ws.on("close", teardown);
    ws.on("error", teardown);
    await rpc("Runtime.enable");
    // window.__rpc outlives the helper; start each connection from a clean slate.
    await rpc("Runtime.evaluate", { expression: "window.__rpc = {}", returnByValue: true });
    connected = true;
    log.debug("CDP connected to Stremio renderer");
  }

  // Returns the live state, or null when CDP is unavailable (debug port off).
  async function read() {
    if (!connected) {
      try {
        await connectOnce();
      } catch (err) {
        teardown();
        log.debug(`CDP unavailable: ${err.message}`);
        return null;
      }
    }
    try {
      const r = await rpc("Runtime.evaluate", { expression: READ_EXPR, returnByValue: true, awaitPromise: true });
      const state = JSON.parse(r.result.value);
      if (state.onPlayer) state.stream = decodeStream(state.streamBlob);
      return state;
    } catch (err) {
      teardown();
      log.debug(`CDP read failed: ${err.message}`);
      return null;
    }
  }

  function stop() {
    teardown();
  }

  return {
    read,
    stop,
    get connected() {
      return connected;
    },
  };
}
